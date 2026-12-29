"""
workshop.py -- everything the window can do to a mod.

Fixing an installed mod happens in place, with the original kept and put back
by Undo. Everything else makes something new and leaves what it was made from
alone: beside a dropped file, or for an installed mod in the app's own folder,
because a second copy inside the game would be loaded alongside the first.

The work itself belongs to patch.py, convert.py and repoint.py. This decides
which files to hand them and where the result goes.
"""

import json
import os
import shutil

import cityhash
import convert
import drops
import iostore
import patch
import repack
import repoint
import slots

from formats import analyse
from formats import moddata
from formats import template
from meshedit import meshparts

from gui import library
from gui import pictures
from gui import preview
from gui import settings
from gui.jobs import plain
from gui.server import Problem

TRIPLE = (".utoc", ".ucas", ".pak")


# ---------------------------------------------------------------------------
# Where things are, and where they go
# ---------------------------------------------------------------------------

def fresh(path):
    """`path`, or the same with a number while something is already there."""
    out, n = path, 2
    while os.path.exists(out):
        out, n = f"{path} {n}", n + 1
    return out


def home_for(entry, options):
    """The folder a new version of this mod is put in."""
    if entry.origin:
        return os.path.dirname(os.path.abspath(entry.origin))
    d = settings.out_dir(options)
    os.makedirs(d, exist_ok=True)
    return d


def is_plugin(entry):
    return analyse.find_uplugin(entry.utoc) is not None


def scope(entry, lib):
    """
    (folder, [utoc]) of everything that belongs with this mod.

    A dropped mod is whatever was dropped, options and all. An installed pak is
    only itself, plus the paks without a model of their own that sit in the same
    folder with it -- its textures and options, when it was given a folder.
    """
    here = os.path.dirname(entry.utoc)
    if entry.origin:
        if os.path.isdir(entry.root):
            return entry.root, patch._find_pak_utocs(entry.root)
        return here, [entry.utoc]
    paks = patch.config.MODS_PAKS_DIR
    if patch._same_path(here, paks):
        return here, [entry.utoc]
    out = [entry.utoc]
    for e in list(lib.entries.values()):
        if e is not entry and not e.origin and patch._path_under(e.utoc, here):
            inside = os.path.relpath(e.utoc, here).lower().split(os.sep)[:-1]
            if not e.facts or not e.facts["models"] or "optional" in inside:
                out.append(e.utoc)
    return here, out


def copy_mod(utoc, folder):
    """One mod's three files into `folder`. Returns the new .utoc."""
    os.makedirs(folder, exist_ok=True)
    base = os.path.splitext(utoc)[0]
    for ext in TRIPLE:
        if os.path.exists(base + ext):
            shutil.copy(base + ext, folder)
    return os.path.join(folder, os.path.basename(base) + ".utoc")


def make_playable(folder, job):
    """
    Bring every model under `folder` to this game version. Converting and
    repointing carry models exactly as they are, and one from the wrong version
    crashes the game the moment it loads.
    """
    for name, utoc in patch.find_mods([folder]).items():
        if patch.mod_status(utoc)[0] == "needs_fix":
            job.step(f"Fixing {name}")
            patch.patch_mod(name, utoc, no_backup=True)


def deliver(made, home, job, lib, title=""):
    """
    Move a finished folder into place and show what is in it. The mod keeps its
    title; an option or a second costume goes by its folder, which is named
    after what the menu called it.
    """
    final = fresh(os.path.join(home, os.path.basename(made)))
    job.harmless = False
    shutil.move(made, final)
    job.out = final

    def called(utoc):
        inside = os.path.relpath(os.path.dirname(utoc), final)
        return title if inside == "." else os.path.basename(inside)

    found = patch.find_mods([final])
    if found:
        job.made = lib.add_drop(final, found, final, True, called)
    return final


# ---------------------------------------------------------------------------
# Fix and undo
# ---------------------------------------------------------------------------

def _keep_backup_honest(entry):
    """
    An earlier version of this mod may have left a backup behind. patch_mod
    keeps a backup it finds, so without this the original about to be changed
    would not be kept at all, and Undo would bring back the older version.
    """
    base = os.path.splitext(os.path.basename(entry.utoc))[0]
    home = os.path.join(patch.BACKUP_DIR, entry.key)
    kept = os.path.join(home, patch._mod_rel(entry.utoc), base)
    if not os.path.exists(kept + ".utoc"):
        return
    now = os.path.splitext(entry.utoc)[0]
    with open(kept + ".utoc", "rb") as a, open(entry.utoc, "rb") as b:
        same = a.read() == b.read()
    if same and os.path.exists(kept + ".ucas") and \
            os.path.getsize(kept + ".ucas") == os.path.getsize(now + ".ucas"):
        return
    os.rename(home, fresh(home + " (older)"))


def fix_installed(entries, job, lib):
    """Fix these in place, one after another; one failing stops only itself."""
    job.total = len(entries)
    for n, e in enumerate(entries):
        title = e.title
        job.step(title, done=n, now=e.id)
        before = library.stamp(e.utoc)
        try:
            with preview.lock_for(e.utoc):
                _keep_backup_honest(e)
                try:
                    changed = patch.patch_mod(e.key, e.utoc)
                except Exception:
                    # Stopped half way through writing: put the original back
                    # rather than leave a mod the game cannot load.
                    if library.stamp(e.utoc) != before:
                        patch.restore(e.key, e.utoc)
                    raise
            lib.moved_on(e, before)
            job.result(title, True, "" if changed else "nothing to fix", e.id)
        except Exception as ex:
            job.log.append(f"{e.key}: {type(ex).__name__}: {ex}")
            job.result(title, False, plain(ex), e.id)
            lib.check([e])
        job.step(done=n + 1)


def undo(entry, job, lib):
    root = entry.undo
    if not root:
        raise Problem("There is no backup of this mod.")
    title = entry.title
    job.step(title, done=0, total=1, now=entry.id)
    before = library.stamp(entry.utoc)
    with preview.lock_for(entry.utoc):
        if not patch.restore(entry.key, entry.utoc, root):
            raise Problem("There is no backup of this mod.")
    lib.moved_on(entry, before)
    job.result(title, True, "", entry.id)
    job.step(done=1)


def fix_copy(entry, job, lib):
    """Fixed copies of everything in a drop, beside it."""
    origin = os.path.abspath(entry.origin)
    job.step(f"Copying {os.path.basename(origin)}")
    if os.path.isfile(origin) and not drops.is_archive(origin):
        out = patch._wrapper_dir(origin)
        patch.patch_mod(entry.key, entry.utoc, out)
        job.out = os.path.join(out, os.path.basename(entry.utoc))
        job.result(entry.title)
        lib.remove([entry.id])
        job.made = lib.add_drop(job.out, {entry.key: job.out}, job.out, True)
        return

    mine = [e for e in list(lib.entries.values()) if e.origin == entry.origin]
    titles = {e.key: e.title for e in mine}
    locks = [preview.lock_for(e.utoc) for e in mine]
    for lock in locks:                  # the copy may be moved, not copied
        lock.acquire()
    try:
        out = patch._copy_to_wrapper(origin)
    finally:
        for lock in locks:
            lock.release()
    found = patch.find_mods([out])
    todo = {k: u for k, u in found.items()
            if patch.mod_status(u)[0] == "needs_fix"}
    job.total = len(todo)
    for n, (name, utoc) in enumerate(todo.items()):
        title = titles.get(name) or library.tidy_name(name)
        job.step(title, done=n)
        try:
            patch.patch_mod(name, utoc, no_backup=True)
            job.result(title)
        except Exception as ex:
            job.log.append(f"{name}: {type(ex).__name__}: {ex}")
            job.result(title, False, plain(ex))
        job.step(done=n + 1)
    job.out = out
    lib.remove([e.id for e in mine])
    job.made = lib.add_drop(out, found, out, made=True)


# ---------------------------------------------------------------------------
# Another costume
# ---------------------------------------------------------------------------

def _survey(utocs):
    """{(kind, stock folder): [pak names]} over these containers."""
    out = {}
    for u in utocs:
        try:
            toc = iostore.Toc(u)
        except Exception:
            continue
        try:
            kind, folders, _others = slots.survey(
                repoint.rename.read_packages(toc))
        except Exception:
            continue
        finally:
            toc.close()
        for f in folders:
            out.setdefault((kind, f), []).append(os.path.basename(u)[:-5])
    return out


def _choice(kind, folder):
    pid = "%016x" % cityhash.package_id(
        f"{slots.ROOTS[kind]}{folder}/Model/{slots.stock(kind)[folder]}")
    return dict(folder=folder, name=slots.label(folder), pid=pid,
                drawn=os.path.exists(pictures.portrait_path("stock-" + pid)))


def places(entry, lib):
    """What this mod replaces now and what it could replace instead."""
    if is_plugin(entry):
        # Conversion always lands on a character's standard costume.
        who = {m["who"] for m in entry.facts["models"]}
        now = {(slots.COSTUME, f): []
               for _pc, f in moddata.PLAYER_TYPES.values()
               if slots.character_name(f) in who}
    else:
        now = _survey(scope(entry, lib)[1])
    return [dict(kind=kind, folder=folder, who=slots.character_name(folder),
                 name=slots.label(folder), paks=paks,
                 choices=[_choice(kind, f)
                          for f in slots.choices_for(kind, folder)])
            for (kind, folder), paks in sorted(now.items())]


def _wanted(picks):
    """The page's answer as repoint.build takes it, checked against the game."""
    out = {}
    for p in picks:
        kind, src, targets = p.get("kind"), p.get("folder"), p.get("to")
        if kind not in slots.ROOTS or not isinstance(targets, list):
            raise Problem("that is not a costume or weapon")
        allowed = slots.choices_for(kind, str(src))
        if any(t not in allowed for t in targets):
            raise Problem("that is not one of this character's")
        out[(kind, src)] = targets
    return out


def _repoint(paks, choices, out, job):
    """Write each of these paks aimed elsewhere, under `out`."""
    written, code = set(), 0
    for n, pak in enumerate(paks):
        job.step(pak["stem"], done=n, total=len(paks))
        pak["out_root"] = out
        code = max(code, repoint.build(pak, choices, written))
    if code:
        raise RuntimeError(job.log[-1].strip() if job.log else
                           "the new version did not check out")
    if not written:
        raise Problem("That is what it replaces already.")


def move(entry, picks, job, options, lib):
    """A copy of a pak mod that replaces something else."""
    choices = _wanted(picks)
    root, utocs = scope(entry, lib)
    name = (os.path.splitext(os.path.basename(entry.origin.rstrip("\\/")))[0]
            if entry.origin else entry.key)
    job.harmless = True
    out = os.path.join(job.temp(), name + repoint.SUFFIX)
    tocs, paks, beside = [], [], []
    try:
        for u in utocs:
            rel = os.path.relpath(os.path.dirname(u), root)
            with preview.lock_for(u):
                got = repoint.gather(u, [], tocs, [])
            for pak in got:
                pak["rel"] = rel
                paks.append(pak)
            if not got:
                beside.append((u, rel))
        _repoint(paks, choices, out, job)
    finally:
        for toc in tocs:
            toc.close()
    # What came with it and replaces no costume, textures say, is still needed.
    for u, rel in beside:
        with preview.lock_for(u):
            copy_mod(u, os.path.normpath(os.path.join(out, rel)))
    make_playable(out, job)
    deliver(out, home_for(entry, options), job, lib, entry.title)


# ---------------------------------------------------------------------------
# Dresscode -> pak
# ---------------------------------------------------------------------------

def to_pak(entry, picks, job, options, lib):
    """A Dresscode mod as paks, on whichever costume was picked."""
    uplugin = analyse.find_uplugin(entry.utoc)
    if not uplugin:
        raise Problem("This is not a Dresscode mod.")
    choices = _wanted(picks)
    job.harmless = True
    tmp = job.temp()
    job.step("Reading the mod")
    with preview.lock_for(entry.utoc):
        toc = iostore.Toc(entry.utoc)
        try:
            runners = convert.prepare_to_loose(toc, uplugin, tmp)
            for n, run in enumerate(runners):
                job.step(done=n, total=len(runners))
                if run():
                    raise RuntimeError(job.log[-1].strip())
        finally:
            toc.close()
    made = os.path.join(tmp, os.listdir(tmp)[0])
    # A mod whose folder was renamed does not match its own contents any more,
    # and converts to a pak with nothing in it.
    if not any(patch.mod_status(u)[1] for u in patch.find_mods([made]).values()):
        raise Problem("Nothing came out of it, so nothing was saved. If this "
                      "mod's folder was ever renamed, download the mod again "
                      "and try that copy.")
    elsewhere = {k: t for k, t in choices.items() if t and t != [k[1]]}
    if elsewhere:
        moved = os.path.join(job.temp(), os.path.basename(made))
        tocs = []
        try:
            paks = repoint.gather(made, [], tocs, [])
            _repoint(paks, elsewhere, moved, job)
        finally:
            for toc in tocs:
                toc.close()
        made = moved
    make_playable(made, job)
    deliver(made, home_for(entry, options), job, lib, entry.title)


# ---------------------------------------------------------------------------
# Pak -> Dresscode
# ---------------------------------------------------------------------------

def draft(entry, job, lib):
    """
    First half of a conversion to Dresscode: a working copy of the mod with its
    dresscode.json written, and what the page needs to ask about it.
    """
    root, utocs = scope(entry, lib)
    name = (os.path.splitext(os.path.basename(entry.origin.rstrip("\\/")))[0]
            if entry.origin else library.tidy_name(entry.key))
    job.harmless = True
    top = job.temp()
    stage = os.path.join(top, name)
    job.step("Making a working copy")
    for u in utocs:
        rel = os.path.relpath(os.path.dirname(u), root)
        with preview.lock_for(u):
            copy_mod(u, os.path.normpath(os.path.join(stage, rel)))
    if entry.origin and os.path.isdir(root):
        _copy_extras(root, stage)
    job.step("Seeing what is in it")
    if not os.path.exists(os.path.join(stage, template.TEMPLATE)):
        code = convert.loose_to_dresscode(stage, analyse.find_mods(stage), True)
        if code is None or code:
            said = [l.strip() for l in job.log if ": " in l]
            raise RuntimeError(said[-1].split(": ", 1)[1] if said else
                               "this mod cannot be turned into a Dresscode mod")
    with open(os.path.join(stage, template.TEMPLATE), encoding="utf-8") as f:
        data = json.load(f)
    mods = analyse.find_mods(stage)
    layout = template.loose_layout(stage, mods)
    where = dict(layout[1]) if layout else {}
    outfits = []
    for o in data.get("outfits") or []:
        at = where.get(o["folder"])
        pid = _outfit_model(at) if at else None
        outfits.append(dict(folder=o["folder"], name=o.get("name", ""),
                            description=o.get("description", ""), pid=pid))
    job.temps.remove(top)               # it outlives this job
    return dict(stage=stage, home=top, entry=entry.id,
                costume=data.get("costume"), restore="restore" in data,
                form=dict(name=data["name"], author=data.get("author", ""),
                          description=data.get("description", ""),
                          stackable=bool(data.get("stackable")),
                          outfits=outfits,
                          variants=data.get("variants") or [],
                          parts=data.get("parts_you_can_combine") or []))


def _copy_extras(root, stage):
    """Pictures and an earlier dresscode.json that came with the mod."""
    for d, _subs, files in os.walk(root):
        for f in files:
            if f.lower().endswith(template.IMAGE_EXTS + (".json", ".bin")):
                to = os.path.join(stage, os.path.relpath(d, root))
                if os.path.isdir(to):
                    shutil.copy(os.path.join(d, f), to)


def _outfit_model(utoc):
    """The package of the model an outfit pak puts on, for its picture."""
    toc = iostore.Toc(utoc)
    try:
        name = convert.mkdc.find_stock_mesh(convert.rename.read_packages(toc))[0]
    finally:
        toc.close()
    return "%016x" % cityhash.package_id(name) if name else None


def publish(entry, sketch, form, pictures, job, options, lib):
    """Second half: write the answers down and build."""
    stage = sketch["stage"]
    path = os.path.join(stage, template.TEMPLATE)
    with open(path, encoding="utf-8") as f:
        data = json.load(f)

    def text(value, most=2000):
        return str(value or "").strip()[:most]

    data["name"] = text(form.get("name"), 120)
    if not data["name"]:
        raise Problem("Give the mod a name first.")
    data["author"] = text(form.get("author"), 120)
    data["description"] = text(form.get("description"))
    data["stackable"] = bool(form.get("stackable"))
    given = {o.get("folder"): o for o in form.get("outfits") or []}
    for o in data.get("outfits") or []:
        mine = given.get(o["folder"], {})
        o["name"] = text(mine.get("name"), 120) or o.get("name", "")
        o["description"] = text(mine.get("description"))
        if o["folder"] in pictures:
            folder = os.path.normpath(os.path.join(stage, o["folder"]))
            _picture(folder, "preview", pictures[o["folder"]])
    if "icon" in pictures:
        _picture(stage, "icon", pictures["icon"])
    known = set(data.get("parts_you_can_combine") or [])
    known |= {p for v in data.get("variants") or [] for p in v["parts"]}
    data["variants"] = [
        dict(name=text(v.get("name"), 120), parts=[
            p for p in v.get("parts") or [] if p in known])
        for v in form.get("variants") or []
        if text(v.get("name")) and any(p in known for p in v.get("parts") or [])]
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)

    job.step("Building the mod")
    code = convert.loose_to_dresscode(stage, analyse.find_mods(stage), True)
    made = [d for d in os.listdir(sketch["home"]) if d.endswith("(Dresscode)")]
    if code or not made:
        said = [l.strip() for l in job.log if l.strip()]
        raise RuntimeError(said[-1] if said else "the mod did not build")
    made = os.path.join(sketch["home"], made[0])
    make_playable(made, job)
    deliver(made, home_for(entry, options), job, lib)
    shutil.rmtree(sketch["home"], ignore_errors=True)


def _picture(folder, name, data):
    """The one picture of that name: another format beside it would win."""
    for f in template.images_in(folder):
        if os.path.splitext(f)[0].lower() == name:
            os.remove(os.path.join(folder, f))
    with open(os.path.join(folder, name + ".png"), "wb") as f:
        f.write(data)


# ---------------------------------------------------------------------------
# Parts
# ---------------------------------------------------------------------------

def without(entry, off, job, options, lib):
    """
    A copy of the mod with parts of its models switched off. `off` is
    {package ID: [part numbers]}, counted in the order the model stores them.
    """
    uplugin = analyse.find_uplugin(entry.utoc)
    name = convert.folder_name(entry.title) or entry.key
    job.harmless = True
    made = os.path.join(job.temp(), f"{name} (parts left out)")
    job.step("Copying the mod")
    with preview.lock_for(entry.utoc):
        if uplugin:
            src = os.path.dirname(uplugin)
            dst = os.path.join(made, os.path.basename(src))
            shutil.copytree(src, dst)
            utoc = os.path.join(dst, os.path.relpath(entry.utoc, src))
        else:
            utoc = copy_mod(entry.utoc, made)
    job.step("Switching parts off")
    toc = iostore.Toc(utoc)
    new = {}
    try:
        for m in meshparts.read_container(toc):
            parts = off.get("%016x" % toc.package_id(m["chunk"]))
            if parts is None or m["error"]:
                continue
            if m["further"] is None:
                raise Problem("This model is stored in a way that would bring "
                              "the parts back in the distance, so they cannot "
                              "be left out.")
            if len(parts) >= len(m["parts"]):
                raise Problem("That would leave nothing to see.")
            data = new.get(m["chunk"]) or toc.read(m["chunk"])
            edited, changed = meshparts.apply(
                data, meshparts.wanted(m, set(parts)))
            if changed:
                new[m["chunk"]] = edited
        if not new:
            raise Problem("Nothing to change: the mod is like that already.")
        folder, base = os.path.split(os.path.splitext(utoc)[0])
        staged = job.temp()
        repack.write(toc, new, staged, base, folder, copy_pak=False)
    finally:
        toc.close()
    for ext in (".utoc", ".ucas"):
        shutil.move(os.path.join(staged, base + ext),
                    os.path.join(folder, base + ext))
    make_playable(made, job)
    deliver(made, home_for(entry, options), job, lib, entry.title)
