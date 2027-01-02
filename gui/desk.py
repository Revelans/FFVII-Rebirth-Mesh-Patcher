"""
desk.py -- what the page can ask for, one method each.

The page never names a file. It names a mod by the ID it was given, and the
folders it can open are the ones listed here, so nothing on the page -- which
shows text out of other people's mods -- can reach anything else on the disk.
A second start of the app does send paths, and has to know a key for it that
the page is never given.
"""

import os
import secrets
import shutil
import subprocess
import threading

import config
import detect
import oodle_setup
import patch

from formats import weapons

from gui import inspection, installation, library
from gui import pictures
from gui import playback, preview, transplant
from gui import settings
from gui import workshop
from gui.jobs import Jobs, Stopped, plain, sweep
from gui.server import Problem, Raw

WHERE_TO_FIND = [
    ("FINAL FANTASY VII REMAKE", r"Engine\...\Win64\oo2core_7_win64.dll"),
    ("ELDEN RING", r"Game\oo2core_6_win64.dll"),
    ("DOOM Eternal", "oo2core_8_win64.dll"),
    ("DEATH STRANDING DIRECTOR'S CUT", "oo2core_7_win64.dll"),
    ("Indiana Jones and the Great Circle", "oo2core_9_win64.dll"),
]


def pid_of(text):
    try:
        return int(str(text), 16) & 0xFFFFFFFFFFFFFFFF
    except ValueError:
        raise Problem("that is not a file in a mod")


def reveal(path):
    """Open a folder, or the folder around a file with the file selected."""
    if not os.path.exists(path):
        raise Problem("That folder is not there any more.")
    if os.name != "nt":
        folder = path if os.path.isdir(path) else os.path.dirname(path)
        subprocess.Popen(["xdg-open", folder])
    elif os.path.isdir(path):
        os.startfile(path)
    else:
        subprocess.Popen(f'explorer /select,"{os.path.normpath(path)}"')


class Desk:
    def __init__(self, server, options=None, window=None):
        self.options = options or settings.Settings()
        self.server = server
        self.window = window            # see gui/window.py
        self.send = self.server.events.send
        self.jobs = Jobs(self.send)
        self.library = library.Library(self.options, self.send)
        self.sketches = {}              # half-finished Dresscode conversions
        self.hit = None                 # what the search for Oodle came up with
        self.key = secrets.token_urlsafe(24)
        self.found = dict(game=config.GAME_DIR, oodle=config.OODLE_DLL)
        for table, names in (
                (self.server.get, "state mods model motion transplant texture art portrait places inspect parts pieces"),
                (self.server.post, "transplant awake show refresh keep fix undo stop batch "
                                   "forget settings choose open draft picture "
                                   "publish discard to_pak move without graft variants install uninstall search "
                                   "use_found quit")):
            for name in names.split():
                table[name] = getattr(self, "do_" + name)
        self.arrange()
        if window:
            window.desk = self          # before the page can ask for anything
        server.ready.set()
        threading.Thread(target=sweep, daemon=True).start()

    # -- settings -------------------------------------------------------------

    def arrange(self):
        """Point the tools at the game, the Oodle library and the folders the
        settings name, or at whatever was found."""
        o = self.options
        here = detect.find_game(settings.beside())
        config.GAME_DIR = o["game_dir"] or here or self.found["game"] or ""
        config._derive()
        near = [detect._oodle_in_dir(d)
                for d in (settings.beside(), settings.data_dir())]
        config.OODLE_DLL = next(
            (p for p in [o["oodle_dll"], *near, self.found["oodle"]]
             if p and os.path.isfile(p)), "")
        patch.MODE = patch.BACKWARD if o["old_game"] else patch.FORWARD
        patch.BACKUP_DIR = settings.backups_dir(o["old_game"])
        preview.forget_game()
        weapons._previews = weapons._menu = weapons._stock_index = None

    def do_state(self, _args=None):
        o = self.options
        return dict(
            version=settings.version(), game=config.GAME_DIR, storage=str(installation.storage()),
            has_game=patch._game_present(), oodle=config.OODLE_DLL,
            can_read=bool(config.OODLE_DLL), old_game=o["old_game"],
            out_dir=settings.out_dir(o), backups=patch.BACKUP_DIR,
            mod_folders=o["mod_folders"], folder_scan=self.library.folder_scan,
            shallow_folders=o["shallow_folders"],
            old_backups=o["old_backups"], author=o["author"],
            classic=o["classic"], calm=o["calm"],
            effects={k: o[k] for k in settings.STAGE_EFFECTS},
            places=[dict(game=g, file=f) for g, f in WHERE_TO_FIND],
            job=self.jobs.public(),
            native=self.window is not None,
            licences=os.path.isfile(settings.LICENCES))

    def do_settings(self, args):
        display = {"classic", "calm", *settings.STAGE_EFFECTS}
        changes = {k: v for k, v in args.items() if k == "old_game" or k in display}
        if "forget_backup" in args:
            changes["old_backups"] = [d for d in self.options["old_backups"]
                                      if d != args["forget_backup"]]
        if "forget_folder" in args or "include_subfolders" in args:
            self.idle()
            folder = args.get("forget_folder", args.get("folder"))
            folders = self.options["mod_folders"]
            if folder not in folders:
                raise Problem("That folder is no longer in your library.")
            shallow = [d for d in self.options["shallow_folders"] if d != folder]
            if "forget_folder" in args:
                folders = [d for d in folders if d != folder]
            elif args["include_subfolders"] is False:
                shallow.append(folder)
            elif args["include_subfolders"] is not True:
                raise Problem("Choose whether to include subfolders.")
            self.options.update(dict(mod_folders=folders, shallow_folders=shallow))
            self.library.refresh()
            return self.do_state()
        if args.get("default") in ("game_dir", "oodle_dll", "out_dir"):
            changes[args["default"]] = ""
        rearrange = bool(changes.keys() - display)
        if "classic" in changes and self.jobs.public():
            raise Problem("Wait for the current task to finish before switching modes.", 409)
        if rearrange:
            self.idle(settle=True)
        self.options.update(changes)
        if rearrange:
            self.rearrange()
        return self.do_state()

    def idle(self, settle=False):
        """Nothing is moved about under a job at work: with the other game
        version chosen half way, it would do the rest of the mods in reverse.
        A search may go on until its question is settled by hand."""
        job = self.jobs.current
        if job and job.state == "running":
            if job.kind != "search":
                raise Problem("Wait until this is finished, or stop it first.",
                              409)
            if settle:
                self.jobs.stop()

    def rearrange(self):
        self.arrange()
        self.send("state", state=self.do_state())
        self.library.refresh()

    def do_choose(self, args):
        """Ask with Windows' own window, then check the answer."""
        what = args.get("what")
        titles = dict(game="Where is FINAL FANTASY VII REBIRTH installed?",
                      oodle="Choose an oo2core DLL",
                      oodle_folder="Choose a game or Unreal Engine folder",
                      out="Where should new versions be saved?",
                      backup="Choose a backups folder of an earlier version",
                      library="Add folders to your mod library",
                      mod="Choose a mod", mod_folder="Choose a mod's folder")
        if what not in titles:
            raise Problem("nothing here", 404)
        if self.window is None:
            raise Problem("This only works in the app's own window.")
        self.idle()
        got = self.window.ask(titles[what], files=what in ("oodle", "mod"), kind=what)
        if not got:
            return dict(chosen=False)
        if what in ("mod", "mod_folder"):
            return self.open(got)
        if what == "library":
            self.idle()
            folders = list(self.options["mod_folders"])
            for path in got:
                path = os.path.realpath(path)
                if not os.path.isdir(path):
                    raise Problem("That folder is no longer available.")
                if library.game_folder(path):
                    raise Problem("The game folder is scanned automatically. Choose a folder outside the game.")
                if not any(patch._same_path(path, d) for d in folders):
                    folders.append(path)
            if folders == self.options["mod_folders"]:
                raise Problem("Those folders are already in your library.")
            self.options.update(dict(mod_folders=folders))
            self.library.refresh()
        else:
            self.take(what, got[0])
        return dict(chosen=True, state=self.do_state())

    def take(self, what, path):
        """A folder or file the user pointed at, for one of the settings."""
        self.idle(settle=True)
        path = os.path.abspath(path)
        if what == "game":
            inner = os.path.join(path, detect.GAME_FOLDER_NAME)
            home = detect.game_around(inner if os.path.isdir(inner) else path)
            if not home:
                raise Problem("That is not the game's folder. Look for the one "
                              "called FINAL FANTASY VII REBIRTH, with a folder "
                              "named End inside it.")
            self.options.update(dict(game_dir=home))
        elif what in ("oodle", "oodle_folder"):
            self.options.update(dict(oodle_dll=self.take_oodle(path)))
        elif what == "out":
            if patch._under_game_mods(path):
                raise Problem("Not inside the game: it would load the new "
                              "version and the original together.")
            self.options.update(dict(out_dir=path))
        elif what == "backup":
            inner = [os.path.join(path, n) for n in ("backups", "unpatch_backups")]
            dirs = [d for d in inner if os.path.isdir(d)] or [path]
            known = self.options["old_backups"]
            self.options.update(dict(
                old_backups=known + [d for d in dirs if d not in known]))
        self.rearrange()

    def take_oodle(self, path):
        """Copy the DLL somewhere it will still be next time."""
        said, answers = [], [path, ""]

        def answer(_prompt):
            if len(answers) == 2:
                said.clear()            # everything so far was instructions
            return answers.pop(0)

        got = oodle_setup.prompt_for_oodle(settings.data_dir(), answer,
                                           lambda text: said.append(text.strip()))
        if not got:
            why = next((s for s in said if s), "That did not work.")
            raise Problem(why.replace(" Try again.", ""))
        return got

    def do_search(self, _args=None):
        """The long way to the Oodle library: look on every disk."""
        def work(job):
            self.hit = detect.search_for_oodle(job.step)
            job.result(self.hit or "", self.hit is not None)

        return self.started(self.jobs.start("search", "Looking for it", work))

    def do_use_found(self, _args=None):
        if not self.hit:
            raise Problem("Nothing was found.")
        self.take("oodle", self.hit)
        return self.do_state()

    # -- the list -------------------------------------------------------------

    def do_mods(self, _args=None):
        return dict(mods=self.library.listing(), folder_scan=self.library.folder_scan)

    def do_refresh(self, _args=None):
        self.idle()
        self.library.refresh()

    def entry(self, args):
        e = self.library.get(args.get("id"))
        if e is None:
            raise Problem("That mod is not in the list any more.", 404)
        return e

    def world(self, args):
        """What a picture or model is looked up in: a mod, or the game alone."""
        if not args.get("id"):
            return preview.World(None)
        return preview.World(preview.open_mod(self.entry(args).utoc))

    def guard(self, args):
        return (preview.lock_for(self.entry(args).utoc) if args.get("id")
                else preview.lock_for(""))

    # -- pictures and models --------------------------------------------------

    def do_model(self, args):
        with self.guard(args):
            return Raw(preview.model(self.world(args), pid_of(args.get("pid")),
                                     motion=args.get("motion") == "1"))

    def donor(self, args):
        entry = self.entry({"id": args["donor"]})
        if entry.stamp != args["donor_stamp"] or entry.stamp != library.stamp(entry.utoc):
            raise Problem("The donor changed. Reopen Transplant.")
        return preview.open_mod(entry.utoc)

    def do_transplant(self, args):
        target = preview.open_mod(self.entry(args).utoc)
        mesh = transplant.Mesh(target.package(pid_of(args["pid"])))
        parts = transplant.selection(mesh, self.donor(args), args)
        return Raw(parts[0].model(parts))

    def do_graft(self, args):
        self.ready()
        self.idle()
        entry = self.entry(args)
        if (entry.stamp != args.get("stamp") or entry.stamp != library.stamp(entry.utoc)
                or self.options["old_game"]):
            raise Problem("Reopen the receiving costume with target version 1.005.")
        donor = self.donor(args)
        direct = args.get("direct") is True
        if direct and (entry.origin or not entry.plugin):
            raise Problem("Reopen the installed Dresscode costume before updating it.")
        variant = None
        if entry.plugin:
            variant = dict(pid=args["pid"], row=int(args["row"]), name=args["name"])
        return self.started(self.jobs.start(
            "update" if direct else "outfit",
            "Adding variant to installed mod" if direct else "Saving transplanted outfit",
            lambda job: workshop.without(entry, {}, job, self.options, self.library,
                                         variant=variant, direct=direct, transfer=(donor, args))))

    def do_motion(self, args):
        try:
            info, buffers = playback.play(preview.game(), args.get("code"), args.get("key"))
            return Raw(preview.pack(info, buffers))
        except (ValueError, OSError, subprocess.SubprocessError) as ex:
            raise Problem("This animation couldn't be read from the installed game.", 422) from ex

    def do_texture(self, args):
        most = max(16, min(4096, int(args.get("max") or 2048)))
        with self.guard(args):
            got = preview.texture(self.world(args), pid_of(args.get("pid")), most)
        if got is None:
            raise Problem("there is no such picture", 404)
        return Raw(got)

    def do_art(self, args):
        name = self.portrait_name(args)
        with self.guard(args):
            got = pictures.art(name, pid_of(args.get("pid")),
                               max(64, min(1440, int(args.get("max") or 720))),
                               lambda: self.world(args))
        if got is None:
            raise Problem("there is no such picture", 404)
        return Raw(got, "image/png", keep=bool(args.get("v")))

    def portrait_name(self, args):
        if args.get("id"):
            e = self.entry(args)
            return f"{e.id}-{e.stamp}"
        return "stock-%016x" % pid_of(args.get("pid"))

    def do_portrait(self, args):
        path = pictures.portrait_path(self.portrait_name(args))
        if not os.path.isfile(path):
            raise Problem("not drawn yet", 404)
        with open(path, "rb") as f:
            data = f.read()
        return Raw(data, pictures.kind_of(data), keep=bool(args.get("v")))

    def do_keep(self, args):
        """The page drew a portrait and hands it over to be kept."""
        if args.get("id") and args.get("v") != self.entry(args).stamp:
            return dict(kept=False)     # the mod changed while it was drawn
        return dict(kept=pictures.keep_portrait(self.portrait_name(args),
                                                args.get("body") or b""))

    # -- work -----------------------------------------------------------------

    def ready(self):
        if not config.OODLE_DLL:
            raise Problem("One file is still missing. See the settings.")

    def started(self, job):
        return dict(job=job.public())

    def do_inspect(self, args):
        return inspection.inspect(self.entry(args))

    def do_parts(self, args):
        return inspection.parts(self.entry(args))

    def do_pieces(self, args):
        grid = [int(args[k]) for k in ("w", "h")] if "w" in args else None
        return inspection.pieces(self.entry(args), pid_of(args.get("pid")),
                                 int(args["section"]), grid)

    def do_batch(self, args):
        self.ready()
        self.idle()
        action, selected = args.get("action"), args.get("selected")
        old = self.options["old_game"]
        if args.get("old_game") is not old:
            raise Problem("The target version changed. Review your selection again.")
        if action not in ("fix", "copies", "undo") or not isinstance(selected, dict) or not selected:
            raise Problem("Choose at least one mod.")
        entries = []
        for key, stamp in selected.items():
            e = self.entry(dict(id=key))
            eligible = e.undo if action == "undo" else e.state == "needs_fix"
            if (not eligible or patch._is_dresscode(e.key) or e.stamp != stamp
                    or not os.path.isfile(e.utoc) or library.stamp(e.utoc) != stamp):
                raise Problem(f"{e.title} changed. Refresh and check your selection again.")
            if action != "copies" and not library.folder_info(e)["in_place"]:
                raise Problem("Save a copy of this download instead.")
            entries.append(e)

        destination = settings.out_dir(self.options)
        if action == "copies" and args.get("beside"):
            origin = entries[0].origin
            if not origin or any(e.origin != origin for e in entries):
                raise Problem("Choose one download to save beside it.")
            destination = os.path.dirname(os.path.abspath(origin))

        def work(job):
            if action == "copies":
                workshop.copy_selected(entries, destination, job, self.library)
            elif action == "fix":
                workshop.fix_installed(entries, job, self.library)
            else:
                for i, e in enumerate(entries):
                    try:
                        workshop.undo(e, job, self.library, i, len(entries))
                    except Stopped:
                        raise
                    except Exception as ex:
                        job.result(e.title, False, plain(ex), e.id)
                        self.library.check([e])
                        job.step(done=i + 1)

        title = {"fix": "Unpatching" if old else "Patching",
                 "undo": "Restoring backups", "copies": "Saving copies"}[action]
        return self.started(self.jobs.start(action, title, work))

    def do_fix(self, args):
        self.ready()
        if args.get("all"):
            todo = [e for e in list(self.library.entries.values())
                    if e.state == "needs_fix" and not e.origin]
            if not todo:
                raise Problem("Nothing needs fixing.")
            # From the top of the list down, so that it can be watched.
            rank = {i: n for n, i in enumerate(args.get("order") or [])}
            todo.sort(key=lambda e: rank.get(e.id, len(rank)))
        else:
            e = self.entry(args)
            if e.origin:
                return self.started(self.jobs.start(
                    "copy", "Making a fixed copy",
                    lambda job: workshop.fix_copy(e, job, self.library)))
            todo = [e]
        return self.started(self.jobs.start(
            "fix", "Fixing your mods" if len(todo) > 1 else "Fixing",
            lambda job: workshop.fix_installed(todo, job, self.library)))

    def do_undo(self, args):
        e = self.entry(args)
        return self.started(self.jobs.start(
            "undo", "Putting the original back",
            lambda job: workshop.undo(e, job, self.library)))

    def do_stop(self, _args=None):
        self.jobs.stop()

    def do_awake(self, _args=None):
        if self.window:
            self.window.awake()

    def do_show(self, args):
        """The app was started a second time, perhaps with mods dropped on it."""
        if not secrets.compare_digest(str(args.get("key")), self.key):
            raise Problem("nothing here", 404)
        if self.window:
            self.window.front()
            if args.get("paths"):
                self.window.open(args["paths"])
        return dict(here=True)

    def open(self, paths):
        """Files dropped on the window or picked. Installed mods are pointed
        out in the list; anything else is opened and added to it."""
        self.ready()
        paths = [os.path.abspath(p) for p in paths
                 if isinstance(p, str) and os.path.exists(p)]
        if not paths:
            raise Problem("Those files could not be read.")

        def holds(p, e):
            return (patch._path_under(e.utoc, p) if os.path.isdir(p) else
                    patch._same_path(os.path.splitext(p)[0],
                                     os.path.splitext(e.utoc)[0]))

        ours = [e.id for e in list(self.library.entries.values())
                if not e.origin and any(holds(p, e) for p in paths)]
        rest = [p for p in paths if not patch._under_game_mods(p)]
        if not rest:
            if not ours:
                raise Problem("There is no mod in there.")
            self.send("installed", ids=ours)
            return dict(installed=ours)

        def work(job):
            for p in rest:
                job.step(f"Opening {os.path.basename(p)}")
                try:
                    known = [e.id for e in list(self.library.entries.values())
                             if e.origin and patch._same_path(e.origin, p)]
                    self.library.remove(known)
                    got = 0
                    for root, origin in library.sources_of(p):
                        found = patch.find_mods([root])
                        got += len(found)
                        job.made += self.library.add_drop(root, found, origin)
                    if not got:
                        raise Problem("There is no mod in there.")
                    job.result(os.path.basename(p))
                except Exception as ex:
                    job.result(os.path.basename(p), False, plain(ex))
            if not job.made:
                raise Problem(job.results[-1]["note"])

        return self.started(self.jobs.start("open", "Opening", work))

    def do_forget(self, args):
        """Take a dropped mod off the list. The files stay where they are."""
        self.idle()
        e = self.entry(args)
        if not e.origin:
            raise Problem("That one is installed.")
        self.library.remove([x.id for x in list(self.library.entries.values())
                             if x.origin == e.origin])

    def do_places(self, args):
        return dict(places=workshop.places(self.entry(args), self.library))

    def do_to_pak(self, args):
        self.ready()
        e, picks = self.entry(args), args.get("picks") or []
        return self.started(self.jobs.start(
            "convert", "Making a pak",
            lambda job: workshop.to_pak(e, picks, job, self.options, self.library)))

    def do_move(self, args):
        self.ready()
        e, picks = self.entry(args), args.get("picks") or []
        return self.started(self.jobs.start(
            "move", "Moving it to another slot",
            lambda job: workshop.move(e, picks, job, self.options, self.library)))

    def do_install(self, args):
        self.ready()
        e = self.entry(args)
        return self.started(self.jobs.start("install", "Installing mod",
            lambda job: installation.manage(e, job, self.library, True)))

    def do_uninstall(self, args):
        self.ready()
        e = self.entry(args)
        return self.started(self.jobs.start("uninstall", "Uninstalling mod",
            lambda job: installation.manage(e, job, self.library, False)))

    def do_variants(self, args):
        self.ready()
        e = self.entry(args)
        direct = args.get("direct") is True
        if not e.plugin or (direct and e.origin) or e.stamp != args.get("stamp"):
            raise Problem("Reopen the costume set before editing its variants.")
        return self.started(self.jobs.start(
            "update" if direct else "variants", "Saving costume variants",
            lambda job: workshop.variants(e, args.get("names"), direct, job, self.options, self.library)))

    def do_without(self, args):
        self.ready()
        e = self.entry(args)
        off = {str(k): [int(n) for n in v]
               for k, v in (args.get("off") or {}).items()}
        cuts = {pid: {int(i): dict(stamp=s["stamp"], hidden=list(map(int, s["hidden"])))
                      for i, s in sections.items()}
                for pid, sections in (args.get("cuts") or {}).items()}
        variant = args.get("variant")
        direct = args.get("direct") is True
        if direct and (e.origin or args.get("stamp") != e.stamp):
            raise Problem("Reopen the installed mod before updating it.")
        return self.started(self.jobs.start(
            "update" if direct else "outfit" if variant else "parts",
            "Updating installed mod" if direct else "Adding outfit variant"
            if variant and not variant.get("replace") else "Saving edited copy",
            lambda job: workshop.without(e, off, job, self.options, self.library,
                                         cuts, args.get("masks"), variant, direct, args.get("focus"))))

    # -- pak to Dresscode, in two steps with a form between them --------------

    def do_draft(self, args):
        self.ready()
        e = self.entry(args)

        def work(job):
            got = workshop.draft(e, job, self.library)
            key = f"d{job.id}"
            self.sketches[key] = dict(got, pictures={})
            self.send("draft", draft=key, form=got["form"], entry=e.id,
                      restore=got["restore"], costume=got["costume"])

        return self.started(self.jobs.start("draft", "Reading the mod", work))

    def sketch(self, args):
        got = self.sketches.get(args.get("draft"))
        if got is None:
            raise Problem("Start the conversion again: this one is over.", 404)
        return got

    def do_picture(self, args):
        """One picture for the mod being built: "icon" or an outfit's folder."""
        s, body = self.sketch(args), args.get("body") or b""
        if pictures.kind_of(body) != "image/png":
            raise Problem("that picture could not be used")
        names = {"icon"} | {o["folder"] for o in s["form"]["outfits"]}
        names.update(s["form"].get("picture_keys", ()))
        if args.get("name") in names:
            s["pictures"][args["name"]] = body

    def do_publish(self, args):
        s = self.sketch(args)
        e = self.entry(dict(id=s["entry"]))
        form = args.get("form") or {}
        if not form.get("restore"):
            self.options.update(dict(author=str(form.get("author") or "")[:120]))

        def work(job):
            workshop.publish(e, s, form, s["pictures"], job, self.options,
                             self.library)
            self.sketches.pop(args["draft"], None)

        return self.started(self.jobs.start("convert", "Building the mod", work))

    def do_discard(self, args):
        s = self.sketches.pop(args.get("draft"), None)
        if s:
            shutil.rmtree(s["home"], ignore_errors=True)

    # -- the rest -------------------------------------------------------------

    def do_open(self, args):
        what = args.get("what")
        if what == "library" and args.get("folder") in self.options["mod_folders"]:
            return reveal(args["folder"])
        if what == "mod":
            e = self.entry(args)
            return reveal(e.origin if e.origin and not e.made else e.utoc)
        where = dict(result=self.jobs.current.out if self.jobs.current else "",
                     out=settings.out_dir(self.options), game=config.GAME_DIR,
                     backups=patch.BACKUP_DIR, mods=config.MODS_DIR,
                     storage=str(installation.storage()) if patch._game_present() else "",
                     paks=config.MODS_PAKS_DIR,
                     licences=settings.LICENCES).get(what)
        if not where:
            raise Problem("nothing here", 404)
        if what == "storage" and not os.path.isdir(where):
            raise Problem("No removed mods or part edit backups yet.")
        if what == "licences":
            return os.startfile(where)
        reveal(where)

    def do_quit(self, _args=None):
        self.jobs.stop()
        if self.window:
            self.window.close()

    def shut(self):
        """Leave nothing behind but what is worth keeping."""
        self.server.closing = True
        self.library.shut()
        for s in list(self.sketches.values()):
            shutil.rmtree(s["home"], ignore_errors=True)
        patch._discard_unpacked()
