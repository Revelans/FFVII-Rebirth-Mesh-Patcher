"""
library.py -- every mod the window shows: what it is, who wears it, and
whether it works on this version of the game.

Finding the mods is patch.py's job, and so is deciding whether one needs
fixing; this adds what a person wants to see -- a proper title, the author, the
characters, a list of models to look at -- and remembers it. Reading a big
library takes seconds, so answers are kept between starts and only a mod whose
files changed is read again.

A drop joins the same list. The user can edit unpacked files in place.
Archives open in a temporary folder and can only be copied.
"""

import concurrent.futures
import hashlib
import os
import re
import threading

import cityhash
import config
import drops
import iostore
import patch
import slots
import stockgraft
import zen

from formats import analyse
from formats import moddata

from gui import pictures
from gui import preview
from gui import settings

METADATA = cityhash.object_id(moddata.METADATA_CLASS, "PDA_ModMetaData_C")
OUTFITS = cityhash.object_id(moddata.CHARACTER_CLASS,
                             "PDA_ModData_Character_C")

PEOPLE = {pc: slots.character_name(folder)
          for pc, folder in moddata.PLAYER_TYPES.values()}
PLAYERS = {t: PEOPLE[pc] for t, (pc, _f) in moddata.PLAYER_TYPES.items()}

# Kept answers from an app that read mods differently are not used.
FACTS = 8

# What a texture's name says it holds: colours, or a map the game shades with,
# which looks like nothing on its own.
COLOURS = set("c d col color colour base basecolor diffuse albedo".split())
MAPS = set("n nrm normal m mr mg mb mask o ao occlusion a alpha r g b e "
           "metallic roughness spec specular black white".split())


def stamp(utoc):
    """Changes whenever the mod does."""
    out = []
    for ext in (".utoc", ".ucas"):
        st = os.stat(os.path.splitext(utoc)[0] + ext)
        out.append(f"{st.st_mtime_ns:x}.{st.st_size:x}")
    return "-".join(out)


def tidy_name(text):
    """
    A file name as a title: zz_BusterSword_P -> Buster Sword. What only sets
    the order files load in goes (zz_, Z8_, 0B_, pakchunk99-), and short bits
    like V2 or 2B stay in one piece.
    """
    text = re.sub(r"(End)?-?WindowsNoEditor$|_+[pP]$", "", text)
    text = re.sub(r"_+[pP]$", "", text)
    text = re.sub(r"^(?:[zZ]+\d*_+|\d+_+|0W?[A-Z]_+|pakchunk\d+-?)+(?=.)", "",
                  text)
    out = re.sub(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])"
                 r"|(?<=[a-z]{2})(?=\d)", " ", text.replace("_", " "))
    return " ".join(out.split()) or text


# What a mod kit fills in when the author does not.
NO_NAME = {"my mods", "my mod", "mod", "new mod", "template"}


def package_of(path):
    """/Mod/Assets/X.X -> /Mod/Assets/X"""
    return path.split(":")[0].split(".")[0] if isinstance(path, str) else ""


def trouble_with(utoc):
    """
    What is wrong with a mod's files themselves, or "". A download that broke
    off reads well up to where it ends, so without this the first to notice
    would be the game.
    """
    try:
        toc = preview.open_mod(utoc).toc
        end = max((at + size for at, size, _whole, _how in toc.blocks), default=0)
    except Exception:
        return "Its .utoc file is damaged. Download the mod again."
    if os.path.getsize(toc.ucas_path) < end:
        return "Part of it is missing. Download the mod again."
    return ""


# ---------------------------------------------------------------------------
# What is in a mod
# ---------------------------------------------------------------------------

BLUEPRINT = cityhash.object_id("/Script/Engine", "BlueprintGeneratedClass", 1)
PLAYER_CLASS = cityhash.object_id("/Script/EndGame", "EndPlayerCharacter", 1)


def outfit_mesh(mod, row):
    """Resolve direct outfits and single-mesh player Blueprint inheritance chains."""
    if not row["actor"]:
        return cityhash.package_id(package_of(row["skeletal_mesh"])) if row["skeletal_mesh"] else None
    if row["skeletal_mesh"]:
        return None
    pid = cityhash.package_id(package_of(row["actor"]))
    seen, meshes = set(), set()
    while pid not in seen and BLUEPRINT in mod.classes.get(pid, ()):
        seen.add(pid)
        pkg = zen.ZenPackage(mod.package(pid))
        cls = pkg.exports[0]
        if cls["cls"] != BLUEPRINT or cls["name"] != mod.leaf(pid) + "_C":
            return None
        for ref in pkg.imports:
            dep = mod.objects.get(ref)
            if preview.skm.SKELETAL_MESH in mod.classes.get(dep, ()):
                meshes.add(dep)
        if cls["super"] == PLAYER_CLASS:
            if len(meshes) == 1:
                mesh = next(iter(meshes))
                if not mod.leaf(mesh).upper().endswith("_WE"):
                    return mesh
            return None
        pid = mod.objects.get(cls["super"])
    return None


def describe(key, utoc):
    """Everything about a mod that does not depend on the game version."""
    mod = preview.open_mod(utoc)
    world = preview.World(mod)
    out = dict(title=tidy_name(key), author="", note="", kind="other", who=[],
               models=[], art=[], outfits=0, menu=False)

    def of_class(cls):
        return [p for p, c in mod.classes.items() if cls in c]

    def picture(host, ref):
        """A menu picture, given as a path or as an import. Some authors name
        a sprite, which is a frame around the texture itself."""
        if isinstance(ref, str) and ref:
            pid = cityhash.package_id(package_of(ref))
        elif isinstance(ref, int) and ref < 0:
            pkg = zen.ZenPackage(mod.package(host))
            found = world.behind(pkg.imports[-ref - 1], mod.deps(host))
            pid = found[1] if found else None
        else:
            return None
        if pid not in mod.chunks:
            return None
        return next(("%016x" % p for p in [pid, *mod.deps(pid)]
                     if preview.TEXTURE2D in mod.classes.get(p, ())), None)

    # --- the menu card and the outfits it registers
    rows = []
    for host in of_class(METADATA):
        card = moddata.read_mod_metadata(mod.package(host))
        out["menu"] = True
        named = (card.get("friendly_name") or "").strip()
        if named and named.lower() not in NO_NAME:
            out["title"] = named
        out["author"] = card.get("created_by") or ""
        out["note"] = card.get("description") or ""
        art = picture(host, card.get("thumbnail"))
        if art:
            out["art"].append(art)
    menus = []
    menu_paths = set()
    for host in of_class(OUTFITS):
        data = mod.package(host)
        if moddata._is_menu_list(data):
            continue
        variants = []
        menus.append(variants)
        menu_paths.update(package_of(n).casefold() for n in zen.ZenPackage(data).names
                          if n.startswith("/") and "." in n)
        for row in moddata.read_outfits(data):
            out["outfits"] += 1
            pid = outfit_mesh(mod, row)
            who = PLAYERS.get(row["player_type"].split("::")[-1].upper(), "")
            art = picture(host, row["preview_image"])
            rows.append((pid, row["name"], who, art))
            variant = dict(name=row["name"], pid="%016x" % pid if pid is not None else None)
            if pid is not None and row["actor"]:
                variant["hint"] = package_of(row["actor"]).split("/")[-1].replace("_", " ")
            variants.append(variant)
    if len(menus) == 1 and any(v["pid"] for v in menus[0]):
        out["variants"] = menus[0]

    # --- the models, in the order the menu lists them
    meshes = of_class(preview.skm.SKELETAL_MESH)
    seen = set()

    def add(pid, label, who, art=None):
        if pid in seen or pid not in mod.classes or pid not in meshes:
            return
        seen.add(pid)
        out["models"].append(dict(pid="%016x" % pid, label=label, who=who,
                                  art=art))

    for pid, name, who, art in rows:
        add(pid, name.strip() or out["title"], who, art)
    # Removed rows leave their soft paths in the name table. Preserve the
    # assets but don't surface them again as unnamed outfits.
    for path in tuple(menu_paths):
        if BLUEPRINT in mod.classes.get(cityhash.package_id(path), ()):
            mesh = outfit_mesh(mod, dict(actor=path, skeletal_mesh=None))
            if mesh is not None:
                menu_paths.add(mod.names[mesh].casefold())
    unused = {p for p in meshes if p not in seen and mod.names[p].casefold() in menu_paths} if seen else set()
    out["unused"] = ["%016x" % p for p in unused]
    rest = [p for p in meshes if p not in seen and p not in unused]
    # The petrified copy of a costume is the same model in stone.
    plain = [p for p in rest
             if not mod.names[p].lower().endswith("_condition")]
    for pid in sorted(plain or rest, key=lambda p: mod.names[p].lower()):
        add(pid, *_named(mod, pid))
    _tell_apart(mod, out["models"])

    for m in out["models"]:
        if m["who"] and m["who"] not in out["who"]:
            out["who"].append(m["who"])
    worn = [m for m in out["models"] if not _is_weapon(mod, int(m["pid"], 16))]
    if worn:
        out["kind"] = "costume"
    elif out["models"]:
        out["kind"] = "weapon"
    elif of_class(preview.TEXTURE2D):
        out["kind"] = "textures"
        out["art"] = out["art"] or _best_picture(mod)
        out["who"] = _mentioned(mod.names.values())
    if not out["who"]:
        said = f"{key} {out['title']}".lower()
        out["who"] = [n for n in dict.fromkeys(PEOPLE.values())
                      if n.lower().replace(" ", "") in said.replace(" ", "")]
    return out


def _is_weapon(mod, pid):
    return bool(re.search(r"/WE\d{4}_\d{2}", mod.names[pid], re.I))


def _mentioned(names):
    """Characters whose folders these names sit in, most often first."""
    hits = [m.group(1).upper() for n in names
            for m in [re.search(r"/(PC\d{4})_\d{2}", n, re.I)] if m]
    return [PEOPLE[p] for p in sorted(set(hits), key=lambda p: -hits.count(p))
            if p in PEOPLE]


def _named(mod, pid):
    """(label, character) of a model nothing in the mod introduces."""
    name = mod.names[pid]
    for kind in (slots.COSTUME, slots.WEAPON):
        folder = slots.folder_of(kind, name)
        # In a Dresscode mod the model keeps its slot's name in a folder of
        # the author's own.
        if not folder and slots.SLOT_ID[kind].fullmatch(mod.leaf(pid)):
            sid = mod.leaf(pid).upper()
            folder = next((f for f in slots.stock(kind)
                           if f.upper().startswith(sid)), None)
        if folder:
            return slots.label(folder), slots.character_name(folder)
    who = _mentioned([name])
    if not who:
        # A model made for a character uses that character's skeleton.
        pkg = zen.ZenPackage(mod.package(pid))
        who = _mentioned(n for n in pkg.names if "skeleton" in n.lower())
    return tidy_name(name.rsplit("/", 1)[-1]), who[0] if who else ""


def _tell_apart(mod, models):
    """
    Give models that share a menu name something of their own: whatever is left
    of their file names once the part they have in common is gone.
    """
    groups = {}
    for m in models:
        groups.setdefault((m["label"], m["who"]), []).append(m)
    for same in groups.values():
        if len(same) == 1:
            continue
        leaves = [mod.leaf(int(m["pid"], 16)) for m in same]
        at = len(os.path.commonprefix([n.lower() for n in leaves]))
        while at and (
                leaves[0][at - 1].isalpha()
                and any(n[at:at + 1].islower() for n in leaves)
                or leaves[0][at - 1].isdigit()
                and any(n[at:at + 1].isdigit() for n in leaves)):
            at -= 1                     # not in the middle of a word or number
        taken = set()
        for m, leaf in zip(same, leaves):
            rest = slots._spaced(leaf[at:].replace("_", " ")).strip()
            name, n = (f"{m['label']} \u00b7 {rest[:1].upper()}{rest[1:]}"
                       if rest else m["label"]), 2
            while name in taken:
                name, n = f"{m['label']} \u00b7 {n}", n + 1
            taken.add(name)
            m["label"] = name


def _best_picture(mod):
    """For a mod of textures: the largest colour one stands for it."""
    ranked = []
    for pid, classes in mod.classes.items():
        if preview.TEXTURE2D not in classes:
            continue
        words = set(re.findall("[a-z]+", slots._spaced(mod.leaf(pid)).lower()))
        size = mod.toc.offlen[mod.chunks[pid]][1]
        bulk = mod.bulks.get((pid, preview.BULK))
        size += mod.toc.offlen[bulk][1] if bulk is not None else 0
        ranked.append((bool(words & COLOURS) - bool(words & MAPS), size, pid))
    for _rank, _size, pid in sorted(ranked, reverse=True)[:12]:
        if pictures.can_show(preview.read_texture(mod.package(pid))):
            return ["%016x" % pid]
    return []


# ---------------------------------------------------------------------------
# The list
# ---------------------------------------------------------------------------

class Entry:
    """One mod in the window."""

    def __init__(self, key, utoc, origin=None, root=None, made=False):
        self.key = key                  # what patch.py calls it
        self.utoc = os.path.abspath(utoc)
        self.origin = origin            # the dropped file it came out of
        self.folder = None              # saved library folder, if discovered
        self.root = root                # the folder that file's contents are in
        self.made = made                # this app wrote it
        self.plugin = False             # a Dresscode mod, not a pak
        self.undo = None                # the backup folder holding its original
        self.called = ""                # a better title than its file name
        self.id = hashlib.sha1(os.path.normcase(self.utoc).encode()
                               ).hexdigest()[:14]
        self.stamp = ""
        self.facts = None
        self.state = "checking"
        self.count = 0
        self.detail = ""
        self.missing = []
        self.size = 0
        self.when = 0.0

    @property
    def title(self):
        return (self.called or (self.facts or {}).get("title")
                or tidy_name(self.key))

    def look(self):
        """Size, date and stamp, from the files themselves."""
        base = os.path.splitext(self.utoc)[0]
        self.stamp = stamp(self.utoc)
        self.size = sum(os.path.getsize(base + e) for e in
                        (".utoc", ".ucas", ".pak") if os.path.exists(base + e))
        self.when = os.path.getmtime(base + ".ucas")


def _game_mark():
    """Changes whenever the game is updated."""
    out = hashlib.sha1()
    for u in stockgraft._utocs():
        st = os.stat(u)
        out.update(f"{u}|{st.st_size}|{st.st_mtime_ns}".encode())
    return out.hexdigest()


def _same_mod(kept, now):
    """
    Whether a backup is this mod before it was fixed. After an update by its
    author it is not, and putting it back would bring the old version with it.
    Fixing changes models and nothing else, so everything else has to match.
    """
    try:
        a, b = iostore.Toc(kept), iostore.Toc(now)
    except Exception:
        return False
    try:
        return a.chunk_ids == b.chunk_ids and all(
            a.offlen[i][1] == b.offlen[i][1] for i in range(a.n)
            if a.chunk_type(i) not in (2, 10))
    finally:
        a.close()
        b.close()


def folder_info(e):
    """The backup location for an in-place patch, or none for a copy-only source."""
    if not e.origin:
        return dict(in_place=True, backup_dir=patch.BACKUP_DIR)
    copy_only = dict(in_place=False, backup_dir="")
    if not patch._same_path(e.root, e.origin) or drops.is_archive(e.origin):
        return copy_only
    path = os.path.realpath(e.utoc)
    if config.GAME_DIR and patch._path_under(path, os.path.realpath(config.GAME_DIR)):
        return copy_only
    if any(part.lower() in ("_patch_backups", "_unpatch_backups", "backups",
                            "unpatch_backups") for part in path.split(os.sep)):
        return copy_only
    if not patch._path_under(path, os.path.realpath(e.origin)):
        return copy_only
    backup = patch._backup_root([e.origin])
    home = os.path.join(backup, e.key, patch._mod_rel(path))
    if not patch._path_under(os.path.realpath(home), os.path.realpath(os.path.dirname(backup))):
        return copy_only
    return dict(in_place=True, backup_dir=backup)


def game_folder(path):
    return bool(config.GAME_DIR and patch._path_under(path, os.path.realpath(config.GAME_DIR)))


def folder_entries(folder, roots, recursive, cancelled, issues):
    """Discover independent sources. Never treat the entire collection as
    one mod when patching, installing or writing a copy."""
    excluded = patch._central_backup_dirs() | {os.path.normcase(settings.data_dir())}
    excluded.update(os.path.normcase(settings.backups_dir(old)) for old in (False, True))
    if config.GAME_DIR:
        excluded.add(os.path.normcase(os.path.realpath(config.GAME_DIR)))
    for base, dirs, files in os.walk(folder, onerror=lambda e: issues.add(e.filename)):
        if cancelled():
            return
        key = os.path.normcase(base)
        # A separately saved child owns its subtree and its own scan setting.
        if ((base != folder and key in roots) or key in excluded
                or os.path.basename(base).lower() in ("_patch_backups", "_unpatch_backups")
                or os.path.normcase(os.path.realpath(base)) != key):
            dirs.clear()
            continue
        if recursive:
            dirs.sort()
        else:
            # A selected Dresscode plugin is itself one mod. Only follow
            # its standard container path, never neighbouring collections.
            if base == folder and not any(n.lower().endswith(".uplugin") for n in files):
                dirs.clear()
            relative = os.path.relpath(base, folder).lower()
            child = {".": "content", "content": "paks",
                     os.path.join("content", "paks"): "windowsnoeditor"}.get(relative)
            dirs[:] = [d for d in dirs if d.lower() == child]
            if base != folder:
                files = [n for n in files if child is None and n.lower().endswith(".utoc")]
        for name in sorted(files):
            if cancelled():
                return
            src = os.path.join(base, name)
            if not (name.lower().endswith(".utoc") or drops.is_archive(src)):
                continue
            if os.path.islink(src):
                continue
            if name.lower().endswith(".utoc"):
                plugin = analyse.find_uplugin(src)
                origin = os.path.dirname(plugin) if plugin else src
                yield Entry(os.path.splitext(name)[0], src, origin, origin)
            else:
                try:
                    # A Downloads folder may contain unrelated large archives.
                    names = drops.archive_listing(src)
                    if not any(n.lower().endswith(".utoc") or drops.is_archive(n) for n in names):
                        continue
                    if cancelled():
                        return
                    root = patch._unpack_to_look(src)
                    if not root:
                        issues.add(src)
                        continue
                    for mod, utoc in patch.find_mods([root]).items():
                        yield Entry(mod, utoc, src, root)
                except (OSError, ValueError):
                    issues.add(src)


class Library:
    """
    The list. Whoever changes it tells the page before letting go of the lock,
    so the page hears about changes in the order they happened.
    """

    def __init__(self, options, send):
        self.options = options
        self.send = send
        self.lock = threading.RLock()
        self.entries = {}               # id -> Entry, in display order
        self.busy = 0
        self.closed = False
        self.generation = 0
        self.folder_scan = {}
        self.discovery = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        saved = settings.read_json("library.json", {})
        self.kept = saved.get("mods", {}) if saved.get("facts") == FACTS else {}
        # Two, however many the processor could run: Python runs one at a time,
        # and more of them only queue up in front of each other. With six, the
        # first look at a library took five times as long as with these.
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=2)

    # -- the game's own costumes -------------------------------------------

    def know_the_slots(self):
        """
        Tell slots.py which costumes and weapons the game has without the
        seconds it takes to read them out of the game. The copy that comes with
        the tool is right until a game update adds one, so it will do for now;
        check_the_slots looks afterwards, once per game version.
        """
        saved = settings.read_json("slots.json", {})
        self.slots_known = saved.get("game") == _game_mark()
        for kind in slots.ROOTS:
            slots.remember(kind, saved["kinds"][kind] if self.slots_known
                           else slots.bundled(kind))

    def check_the_slots(self):
        if self.slots_known or not patch._game_present():
            return
        self.slots_known = True
        kinds = {kind: slots.read_stock(kind) or slots.bundled(kind)
                 for kind in slots.ROOTS}
        stockgraft._tocs.clear()        # every file name in the game: big
        for kind, found in kinds.items():
            slots.remember(kind, found)
        try:
            settings.write_json("slots.json", dict(game=_game_mark(), kinds=kinds))
        except OSError:
            pass

    # -- finding ------------------------------------------------------------

    def refresh(self):
        """List installed mods first. Discover saved folders in the background."""
        self.know_the_slots()
        # Without the Oodle library nothing can be read, and a list of nothing
        # but failures would only be in the way of saying so.
        found = (patch.find_mods() if patch._game_present()
                 and config.OODLE_DLL else {})
        preview.stock_the_shelf(list(found.values()))
        patch._avail = None             # which companion mods are installed
        with self.lock:
            self.generation += 1
            old = self.entries
            self.entries = {}
            fresh = [Entry(k, u) for k, u in found.items()]
            for e in fresh:
                self.entries[e.id] = e
            for e in old.values():
                if e.origin and not e.folder and e.id not in self.entries:
                    e.state, e.undo = "checking", None
                    self.entries[e.id] = e
            folders = self.options["mod_folders"] if config.OODLE_DLL else []
            self.folder_scan = {d: "Scanning…" for d in folders}
            self.send("folders", scan=self.folder_scan)
            if folders:
                self.busy += 1
                self.discovery.submit(self._discover, self.generation, folders,
                                      set(self.options["shallow_folders"]))
            self.send("list")
            # Still under the lock: whenever nothing is left to read, what is
            # known about mods that are not in the list is thrown away, and
            # these have not been looked at yet.
            self.check(list(self.entries.values()))

    def _discover(self, generation, folders, shallow):
        def cancelled():
            return self.closed or generation != self.generation

        def publish(batch):
            # Let the reader pool and the UI start on large collections
            # while the scanner continues unpacking later archives.
            with self.lock:
                if cancelled():
                    return 0
                fresh = []
                for e in batch:
                    if e.id not in self.entries:
                        self.entries[e.id] = e
                        fresh.append(e)
                if fresh:
                    self.send("list")
                    self.check(fresh)
                return len(fresh)

        roots = {os.path.normcase(d) for d in folders}
        try:
            for folder in folders:
                if cancelled():
                    return
                issues, pending, count = set(), [], 0
                status = ""
                try:
                    if not os.path.isdir(folder):
                        status = "Folder unavailable"
                    elif game_folder(folder):
                        status = "Managed by the game"
                    else:
                        for entry in folder_entries(folder, roots, folder not in shallow, cancelled, issues):
                            entry.folder = folder
                            pending.append(entry)
                            if len(pending) == 10:
                                count += publish(pending)
                                pending.clear()
                except (OSError, ValueError):
                    issues.add(folder)
                count += publish(pending)
                with self.lock:
                    if cancelled():
                        return
                    status = status or ("1 mod" if count == 1 else f"{count} mods")
                    if issues:
                        status += f" · {len(issues)} unreadable"
                    self.folder_scan = {**self.folder_scan, folder: status}
                    self.send("folders", scan=self.folder_scan)
        finally:
            self._finished()

    def add_drop(self, root, found, origin, made=False, called=None):
        """Entries for a dropped file or folder, or for something the app just
        wrote; `found` is find_mods' answer for it. Newest first in the list,
        and what can be looked at before its options."""
        new = [Entry(k, u, origin, root, made) for k, u in found.items()]
        for e in new:                   # read here: the page shows it next
            self.read(e)
            if called and not e.facts["menu"]:
                e.called = called(e.utoc)
        new.sort(key=lambda e: not e.facts["models"])
        with self.lock:
            fresh = {e.id: e for e in new}
            self.entries = {**fresh, **{i: e for i, e in self.entries.items()
                                        if i not in fresh}}
            for e in new:
                self.send("mod", mod=self.public(e))
            self.send("order", ids=list(self.entries))
        return [e.id for e in new]

    def moved_on(self, e, before):
        """The app itself changed this mod. It looks the same as it did, so what
        was known about it and its portrait still hold."""
        old = f"{e.id}-{before}"
        with self.lock:
            e = self.entries.get(e.id, e)   # the list may be a newer one by now
            facts = self.kept.get(old, {}).get("facts")
            new = f"{e.id}-{stamp(e.utoc)}"
            if facts and new != old:
                self.kept.setdefault(new, {})["facts"] = facts
        pictures.rename(old, new)
        self.read(e)
        self.save()
        self.announce(e)

    def remove(self, ids):
        with self.lock:
            for i in ids:
                self.entries.pop(i, None)
            self.send("order", ids=list(self.entries))

    def announce(self, e):
        """Tell the page about a mod, unless it left the list meanwhile."""
        with self.lock:
            if self.entries.get(e.id) is e:
                self.send("mod", mod=self.public(e))

    # -- reading ------------------------------------------------------------

    def check(self, entries):
        """Read these in the background and announce each as it is known."""
        with self.lock:
            if self.closed:
                return
            entries = [self.entries.get(e.id, e) for e in entries]
            self.busy += len(entries)
            for e in entries:
                self.pool.submit(self._check, e)
            if not self.busy:
                self.pool.submit(self._settled)

    def _check(self, e):
        try:
            if self.get(e.id) is e:
                self.read(e)
                self.announce(e)
        finally:
            self._finished()

    def _finished(self):
        with self.lock:
            self.busy -= 1
            last = not self.busy and not self.closed
        if last:
            self._settled()

    def _settled(self):
        self.save()
        self.send("settled")
        self.check_the_slots()

    def read(self, e):
        """Fill in one entry, from memory where the files have not changed. Not
        while it is being written: half of it would be from before."""
        with preview.lock_for(e.utoc):
            self._read(e)

    def _read(self, e):
        try:
            e.look()
        except OSError as ex:
            e.state, e.detail = "error", (
                "One of its files is missing: "
                f"{os.path.basename(ex.filename or '')}. Install it again.")
            e.facts = e.facts or dict(
                title=tidy_name(e.key), author="", note="", kind="other",
                who=[], models=[], art=[], outfits=0, menu=False)
            return
        note = f"{e.id}-{e.stamp}"
        kept = self.kept.get(note, {})
        # Ignore older forward scans that flagged full-precision UVs alone.
        way = "old" if self.options["old_game"] else "new_v2"
        e.facts = kept.get("facts")
        if not e.facts:
            try:
                e.facts = describe(e.key, e.utoc)
            except Exception as ex:
                e.facts = dict(title=tidy_name(e.key), author="", note="",
                               kind="other", who=[], models=[], art=[],
                               outfits=0, menu=False, trouble=str(ex))
        got = kept.get(way)
        if not got:
            wrong = trouble_with(e.utoc)
            got = (["error", 0, wrong] if wrong
                   else list(patch.mod_status(e.utoc)))
        e.state, e.count, e.detail = got
        if patch._is_dresscode(e.key):
            e.state = "none"
        e.missing = patch._missing_reqs(e.utoc)
        e.plugin = analyse.find_uplugin(e.utoc) is not None
        e.undo = self.backup_of(e) if e.state == "patched" else None
        if e.state != "error":
            with self.lock:
                row = self.kept.setdefault(note, {})
                row["facts"], row[way] = e.facts, got

    def save(self):
        with self.lock:
            live = {f"{e.id}-{e.stamp}" for e in self.entries.values()
                    if not e.origin or e.folder}
            portraits = {f"{e.id}-{e.stamp}" for e in self.entries.values()}
            self.kept = {k: v for k, v in self.kept.items() if k in live}
            # A copy, as other mods may well be read while it is written.
            kept = dict(facts=FACTS,
                        mods={k: dict(v) for k, v in self.kept.items()})
        try:
            settings.write_json("library.json", kept)
            pictures.tidy(portraits)
        except OSError:
            pass                        # a full disk costs speed, not mods

    def shut(self):
        """The app is closing. What has not been read by now can wait until next
        time; Python would otherwise finish all of it first."""
        with self.lock:
            self.closed = True
            self.pool.shutdown(wait=False, cancel_futures=True)
        self.discovery.shutdown(cancel_futures=True)
        self.save()

    # -- telling ------------------------------------------------------------

    def backup_of(self, e):
        """The backup folder holding this mod's untouched original, or None."""
        roots = [patch.BACKUP_DIR] + list(self.options["old_backups"])
        if e.origin:
            folder = folder_info(e)
            if not folder["in_place"]:
                return None
            roots = [folder["backup_dir"]]
        base = os.path.splitext(os.path.basename(e.utoc))[0] + ".utoc"
        for root in roots:
            home = os.path.join(root, e.key)
            for d in (os.path.join(home, patch._mod_rel(e.utoc)), home):
                kept = os.path.join(d, base)
                if (os.path.isfile(kept) and os.path.isfile(kept[:-5] + ".ucas")
                        and _same_mod(kept, e.utoc)):
                    return root
        return None

    def public(self, e):
        """What the page is told about a mod."""
        f = e.facts or {}
        name = f"{e.id}-{e.stamp}"
        return dict(
            id=e.id, key=e.key, title=e.title,
            author=f.get("author", ""), note=f.get("note", ""),
            kind=("framework" if patch._is_dresscode(e.key)
                  else f.get("kind", "other")),
            who=f.get("who", []), models=f.get("models", []), variants=f.get("variants", []),
            art=f.get("art", []), menu=f.get("menu", False),
            source=("made" if e.made else "drop" if e.origin
                    else patch.mod_source(e.utoc)),
            format="dresscode" if e.plugin else "pak",
            origin=os.path.basename(e.origin) if e.origin else "",
            removed=bool(e.origin and config.GAME_DIR and patch._path_under(
                e.utoc, os.path.join(config.GAME_DIR, "End", "Mesh Patcher", "Removed"))),
            origin_path=e.origin or "", file=e.utoc, undo_dir=e.undo or "",
            folder=e.folder,
            relative=(os.path.relpath(e.utoc, e.root) if e.root and os.path.isdir(e.root)
                      else os.path.basename(e.utoc) if e.origin else e.utoc),
            copy_dir=patch._wrapper_dir(e.origin) if e.origin else "",
            **folder_info(e),
            state=e.state, count=e.count, detail=e.detail, missing=e.missing,
            size=e.size, when=e.when, stamp=e.stamp,
            portrait=os.path.exists(pictures.portrait_path(name)),
            undo=e.undo is not None,
        )

    def listing(self):
        with self.lock:
            entries = list(self.entries.values())
        return [self.public(e) for e in entries]

    def get(self, i):
        with self.lock:
            return self.entries.get(i)


# ---------------------------------------------------------------------------
# Dropped files
# ---------------------------------------------------------------------------

def sources_of(path):
    """
    (what to call it, folder or file to search, origin) for a dropped path.
    An archive is unpacked to a temporary folder first; a .ucas or .pak stands
    for the .utoc beside it, since people drop whichever they see.
    """
    path = os.path.abspath(path)
    stem, ext = os.path.splitext(path)
    if os.path.isfile(path) and ext.lower() in (".ucas", ".pak", ".utoc"):
        if not os.path.isfile(stem + ".utoc"):
            raise ValueError(f"{os.path.basename(path)} is only one part of a "
                             "mod. Drop the whole folder or the download.")
        return [(stem + ".utoc", stem + ".utoc")]
    if drops.is_archive(path):
        got = patch._unpack_to_look(path)
        if got is None:
            raise ValueError(f"could not unpack {os.path.basename(path)}. "
                             "Unpack it yourself and drop the folder instead.")
        return [(got, path)]
    if os.path.isdir(path):
        out = [(path, path)]
        for arc in drops.archives_in(path):
            got = patch._unpack_to_look(arc)
            if got:
                out.append((got, path))
        return out
    raise ValueError(f"{os.path.basename(path)} is not a mod. Drop a mod's "
                     "folder, or its .zip, .7z or .rar.")
