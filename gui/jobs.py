"""
jobs.py -- one piece of work at a time, with the window told how it is going.

The tools behind the app talk with print(). In a window there is no console to
print to, so Voice stands in for it and hands every line to the job that is
running, which is where the text under the progress bar comes from.
"""

import errno
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import traceback

from gui.server import Problem

WORKING = "meshpatcher-"                # what a working folder's name starts with

# What the tools print while they work, and how the card under a progress bar
# puts it. Whatever else they say is meant for a console: it goes to the log.
SAID = [(re.compile(line), shown) for line, shown in (
    (r"scanning (\d+) files?", r"Reading \1 files"),
    (r"scanning file (\d+)/(\d+)", r"Reading file \1 of \2"),
    (r"fixed\s+(?:\S.*[/\\])?(\S.*?)(?:\.uasset)?\s+\((?:removed|added) ",
     r"Fixed \1"),
    (r"backing up originals", "Keeping the original"),
    (r"rebuilding the mod file|reading chunk|writing (?:[\d,]+ MB|the mod)",
     "Writing the mod"),
    (r"rewriting (\d+) packages", r"Rewriting \1 files"),
    (r"(?:Unpacking|Extracting) (.+?)(?: to .*)? \.\.\.$", r"Unpacking \1"),
    (r"check(?:ing|ed) .*\.utoc", "Checking the result"),
    (r"((?:reading|merging|packing|comparing|checking|sorting) [\w ]+?)"
     r"(?: \.\.\.)? (\d+)/(\d+)", r"\1 \2 of \3"),
)]


def heard(line):
    """A printed line as the card shows it, or "" if it is not for the card."""
    for pattern, shown in SAID:
        found = pattern.match(line.strip())
        if found:
            text = found.expand(shown)
            return text[:1].upper() + text[1:]
    return ""


class Voice:
    """Takes the place of sys.stdout. A line printed on a job's thread goes to
    that job; anything else goes where it always did, if there is anywhere."""

    encoding, errors = "utf-8", "replace"

    def __init__(self, under):
        self.under = under
        self.here = threading.local()

    def write(self, text):
        ear = getattr(self.here, "ear", None)
        if ear:
            ear(text)
        elif self.under:
            try:
                self.under.write(text)
            except UnicodeEncodeError:      # an old console, a Chinese title
                self.under.write(text.encode("ascii", "replace").decode())
        return len(text)

    def flush(self):
        if self.under:
            self.under.flush()

    def isatty(self):
        """The tools count along on a console and keep quiet otherwise. For a
        job the counting is welcome."""
        return getattr(self.here, "ear", None) is not None


def give_voice():
    if not isinstance(sys.stdout, Voice):
        sys.stdout = Voice(sys.stdout)
    return sys.stdout


class Stopped(Exception):
    """The user pressed Stop."""


def plain(ex):
    """What went wrong, for somebody who is not a programmer."""
    if isinstance(ex, OSError):
        code = getattr(ex, "winerror", None)
        if isinstance(ex, PermissionError) or code in (5, 32, 33):
            return ("Windows would not let the app change this file. Close the "
                    "game if it is running, then try again.")
        if ex.errno == errno.ENOSPC or code == 112:
            return "The disk is full. Free some space and try again."
        if isinstance(ex, FileNotFoundError):
            return (f"A file is not there any more: "
                    f"{os.path.basename(ex.filename or '')}")
    if isinstance(ex, (Problem, RuntimeError, ValueError, NotImplementedError)):
        text = " ".join(str(ex).split())
        # The command line prints these after a colon, so they start small.
        first = text.split(" ")[0]
        return text[:1].upper() + text[1:] if first.isalpha() else text
    return f"{type(ex).__name__}: {ex}"


class Job:
    def __init__(self, number, kind, title, send):
        self.id, self.kind, self.title = number, kind, title
        self.send = send
        self.state = "running"
        self.total = self.done = 0
        self.now = ""                   # the mod being worked on
        self.text = ""
        self.results = []
        self.out = ""                   # a folder worth opening afterwards
        self.made = []                  # new entries this produced
        self.error = ""
        self.log = []
        self.stopping = False
        self.harmless = False           # nothing outside temp is being written
        self.temps = []
        self.told = 0.0

    # -- called by the work

    def step(self, text=None, done=None, total=None, now=None):
        """Something moved on. Raises Stopped if the user has had enough."""
        if self.stopping:
            raise Stopped()
        if text is not None:
            self.text = text
        if done is not None:
            self.done = done
        if total is not None:
            self.total = total
        if now is not None:
            self.now = now
        self.tell()

    def hear(self, text):
        if self.harmless and self.stopping:
            raise Stopped()             # out of the middle of a tool
        counter = text.startswith("\r")
        for line in re.split(r"[\r\n]+", text):
            if not line.strip():
                continue
            if not counter:
                self.log.append(line.rstrip())
            self.text = heard(line) or self.text
            if time.monotonic() - self.told > 0.08:
                self.tell()

    def temp(self):
        d = tempfile.mkdtemp(prefix=WORKING)
        self.temps.append(d)
        return d

    def result(self, title, ok=True, note="", entry=""):
        self.results.append(dict(title=title, ok=ok, note=note, entry=entry))

    # -- told to the page

    def public(self):
        out = {k: getattr(self, k) for k in (
            "id", "kind", "title", "state", "total", "done", "now", "text",
            "results", "out", "made", "error")}
        if self.state != "running" or any(not r["ok"] for r in self.results):
            out["log"] = "\n".join(self.log[-200:])
        return out

    def tell(self):
        self.told = time.monotonic()
        self.send("job", job=self.public())


def sweep():
    """
    Remove the working folders of a run that was cut off, by a crash or a power
    cut: what came out of a dropped archive can be gigabytes. Those from the
    last day stay, in case some other copy of the app is using them.
    """
    top = tempfile.gettempdir()
    for name in os.listdir(top):
        d = os.path.join(top, name)
        try:
            if (name.startswith(WORKING) and os.path.isdir(d)
                    and time.time() - os.path.getmtime(d) > 86400):
                shutil.rmtree(d, ignore_errors=True)
        except OSError:
            pass                        # gone, or somebody else's


class Jobs:
    def __init__(self, send):
        self.send = send
        self.lock = threading.Lock()
        self.current = None
        self.count = 0
        self.voice = give_voice()

    def start(self, kind, title, work):
        """Run work(job) in the background. One at a time: two jobs writing
        mods at once is never what anybody meant."""
        with self.lock:
            if self.current and self.current.state == "running":
                raise Problem("Something else is still running. Wait for it to "
                              "finish, or stop it first.", 409)
            self.count += 1
            job = self.current = Job(self.count, kind, title, self.send)
        threading.Thread(target=self._run, args=(job, work), daemon=True).start()
        return job

    def _run(self, job, work):
        self.voice.here.ear = job.hear
        job.tell()
        try:
            work(job)
            job.state = "done"
        except Stopped:
            job.state = "stopped"
        except Exception as ex:
            job.state = "failed"
            job.error = plain(ex)
            if not isinstance(ex, Problem):
                job.log += traceback.format_exc().splitlines()
        finally:
            self.voice.here.ear = None
            for d in job.temps:
                shutil.rmtree(d, ignore_errors=True)
            job.now = ""
            job.tell()

    def stop(self):
        with self.lock:
            if self.current:
                self.current.stopping = True

    def public(self):
        job = self.current
        return job.public() if job and job.state == "running" else None
