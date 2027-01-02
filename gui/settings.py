"""
settings.py -- where the app keeps its things, and what it was told.

A single-file app is unpacked to a temporary folder every time it starts and
that folder is deleted when it closes, so nothing worth keeping may live
beside the code. Everything that has to survive goes here instead:

    %LOCALAPPDATA%\\FFVII Rebirth Mesh Patcher\\
        settings.json       the choices made in the window
        library.json        what was found out about each mod, so the next
                            start does not have to read them all again
        pictures\\           one rendered picture per mod
        backups\\            the originals of every mod fixed in place
        unpatch_backups\\    the same, for game version 1.004
        window\\             what the browser engine in the window keeps
        running.json        how a second start finds the window that is open

Run from the source folder, backups stay where the command line keeps them, so
either one can undo what the other did.
"""

import json
import os
import sys
import threading

NAME = "FFVII Rebirth Mesh Patcher"
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FROZEN = bool(getattr(sys, "frozen", False))
# Written by devtools/mkexe.py, like version.txt; neither exists in the source.
LICENCES = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        "licenses.txt")

STAGE_EFFECTS = ("currents", "background_currents", "particles", "water", "lighting", "shadows", "contact")

DEFAULTS = dict(
    game_dir="",            # "" means: find it
    oodle_dll="",
    old_game=False,         # playing on 1.004 -- everything runs in reverse
    out_dir="",             # where converted copies of installed mods go
    mod_folders=[],         # additional locations to scan for uninstalled mods
    shallow_folders=[],     # saved folders where Include subfolders is off
    old_backups=[],         # backup folders of an earlier copy of the tool
    classic=False,
    calm=False,             # fewer effects
    **dict.fromkeys(STAGE_EFFECTS, True),
    author="",              # who the last Dresscode mod was made by
    window=[],              # where it was: x, y, width, height, maximized
)


def version():
    """What devtools/mkexe.py stamped on this build."""
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                               "version.txt"), encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return "from source"


def data_dir():
    base = os.environ.get("MESH_PATCHER_DATA")
    if not base:
        if os.name == "nt":
            root = (os.environ.get("LOCALAPPDATA")
                    or os.path.expanduser(r"~\AppData\Local"))
        else:
            root = (os.environ.get("XDG_DATA_HOME")
                    or os.path.expanduser("~/.local/share"))
        base = os.path.join(root, NAME)
    os.makedirs(base, exist_ok=True)
    return base


def beside():
    """The folder the user sees: the one holding the .exe, or the source."""
    return os.path.dirname(os.path.abspath(sys.executable)) if FROZEN else REPO


def _file(name):
    return os.path.join(data_dir(), name)


def read_json(name, default):
    try:
        with open(_file(name), encoding="utf-8") as f:
            got = json.load(f)
        return got if isinstance(got, type(default)) else default
    except (OSError, ValueError):
        return default


_write_lock = threading.Lock()


def write_json(name, value):
    """Written beside and moved into place, so a crash half way through leaves
    the old file rather than half of the new one."""
    path = _file(name)
    with _write_lock:
        tmp = path + ".new"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(value, f, indent=1, ensure_ascii=False)
        os.replace(tmp, path)


class Settings:
    def __init__(self):
        saved = read_json("settings.json", {})
        self.values = {k: saved.get(k, v) if isinstance(saved.get(k, v), type(v))
                       else v for k, v in DEFAULTS.items()}
        self.values["mod_folders"] = [p for p in self.values["mod_folders"]
                                      if isinstance(p, str) and os.path.isabs(p)]
        self.values["shallow_folders"] = [p for p in self.values["mod_folders"]
                                          if p in self.values["shallow_folders"]]

    def __getitem__(self, key):
        return self.values[key]

    def update(self, changes):
        for k, v in changes.items():
            if k in DEFAULTS and isinstance(v, type(DEFAULTS[k])):
                self.values[k] = v
        write_json("settings.json", self.values)


def backups_dir(old_game=False):
    """Where originals go before a mod is fixed in place."""
    name = "unpatch_backups" if old_game else "backups"
    home = beside()
    if not FROZEN or os.path.isdir(os.path.join(home, name)):
        return os.path.join(home, name)
    return os.path.join(data_dir(), name)


def out_dir(settings):
    """Where a converted copy of an INSTALLED mod is put. Beside the original
    would be inside the game, which would load both."""
    if settings["out_dir"]:
        return settings["out_dir"]
    docs = os.path.join(os.path.expanduser("~"), "Documents")
    return os.path.join(docs if os.path.isdir(docs) else
                        os.path.expanduser("~"), NAME)
