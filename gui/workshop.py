"""
workshop.py -- everything the window can do to a mod.

In-place fixes keep an original for Undo. Copies go outside the game so that
it does not load both versions.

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

from gui import installation, library
from gui import opacity
from gui import outfit
from gui import pictures
from gui import preview
from gui import settings
from gui.jobs import Stopped, plain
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

def _keep_backup_honest(entry, backup_dir):
    """
    An earlier version of this mod may have left a backup behind. patch_mod
    keeps a backup it finds, so without this the original about to be changed
    would not be kept at all, and Undo would bring back the older version.
    """
    base = os.path.splitext(os.path.basename(entry.utoc))[0]
    home = os.path.join(backup_dir, entry.key)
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
        try:
            with preview.lock_for(e.utoc):
                folder = library.folder_info(e)
                if not folder["in_place"]:
                    raise Problem("Make a copy instead. This source cannot be changed in place.")
                backup = folder["backup_dir"]
                before = library.stamp(e.utoc)
                if before != e.stamp:
                    raise Problem("The files changed. Refresh and try again.")
                _keep_backup_honest(e, backup)
                try:
                    changed = patch.patch_mod(e.key, e.utoc, backup_dir=backup)
                except Exception:
                    # Stopped half way through writing: put the original back
                    # rather than leave a mod the game cannot load.
                    if library.stamp(e.utoc) != before:
                        patch.restore(e.key, e.utoc, backup)
                    raise
            lib.moved_on(e, before)
            job.result(title, True, "" if changed else "nothing to fix", e.id)
        except Exception as ex:
            job.log.append(f"{e.key}: {type(ex).__name__}: {ex}")
            job.result(title, False, plain(ex), e.id)
            lib.check([e])
        job.step(done=n + 1)


def undo(entry, job, lib, index=0, total=1):
    title = entry.title
    job.step(title, done=index, total=total, now=entry.id)
    with preview.lock_for(entry.utoc):
        root = entry.undo
        if not root or root != lib.backup_of(entry):
            raise Problem("No matching original was found. Refresh the list and try again.")
        before = library.stamp(entry.utoc)
        if before != entry.stamp:
            raise Problem("The files changed. Refresh and try again.")
        if not patch.restore(entry.key, entry.utoc, root):
            raise Problem("There is no backup of this mod.")
    lib.moved_on(entry, before)
    job.result(title, True, "", entry.id)
    job.step(done=index + 1)


def copy_selected(entries, destination, job, lib):
    """Stage each download separately. Publish only complete copies."""
    if patch._under_game_mods(os.path.realpath(destination)):
        raise Problem("Choose a folder outside the game's mods.")
    groups = {}
    for e in entries:
        groups.setdefault(e.root or e.utoc, []).append(e)
    job.total = len(entries)
    wrapper = fresh(os.path.join(destination, patch.MODE["wrapper"]))

    def skip(folder, names):
        return [n for n in names if n.lower() in (
            "_patch_backups", "_unpatch_backups", "backups", "unpatch_backups")
            or os.path.islink(os.path.join(folder, n))
            or os.path.realpath(os.path.join(folder, n)) == os.path.realpath(wrapper)
            or drops.is_archive(os.path.join(folder, n))]

    for group in groups.values():
        e = group[0]
        job.harmless = True
        job.step(f"Copying {e.title}", now=e.id)
        try:
            plugin = analyse.find_uplugin(e.utoc)
            root = (e.root if e.origin and os.path.isdir(e.root) else
                    os.path.dirname(plugin) if plugin else None)
            name = os.path.basename(e.origin or root or e.utoc)
            if not os.path.isdir(e.origin or root or e.utoc):
                name = os.path.splitext(name)[0]
            if not name.strip(" ."):
                raise Problem("Open a named mod folder or file.")
            stage = os.path.join(job.temp(), name)
            if root:
                if patch._path_under(os.path.realpath(stage), os.path.realpath(root)):
                    raise Problem("Open just the mod's folder.")
                shutil.copytree(root, stage, ignore=skip)
            else:
                root, files = scope(e, lib)
                for u in files:
                    copy_mod(u, os.path.join(stage, os.path.relpath(os.path.dirname(u), root)))
            for i, item in enumerate(group):
                job.step(item.title, done=len(job.results) + i, now=item.id)
                target = os.path.join(stage, os.path.relpath(item.utoc, root))
                if not patch._path_under(target, stage) or not os.path.isfile(target):
                    raise Problem("Could not locate this mod in the copy.")
                if not patch.patch_mod(item.key, target, no_backup=True):
                    raise Problem("The files changed. Refresh and try again.")
            stage = patch._fix_loader_names(stage)
            job.step("Saving the copy")
            job.harmless = False
            os.makedirs(wrapper, exist_ok=True)
            out = fresh(os.path.join(wrapper, os.path.basename(stage)))
            if patch._dresscode_stem(stage) and os.path.basename(out) != os.path.basename(stage):
                out = os.path.join(out, os.path.basename(stage))
            shutil.move(stage, out)
            job.out = wrapper
            job.made.extend(lib.add_drop(out, patch.find_mods([out]), out, True))
            for item in group:
                job.result(item.title, True, out, item.id)
        except Stopped:
            raise
        except Exception as ex:
            for item in group:
                job.result(item.title, False, plain(ex), item.id)
        job.step(done=len(job.results))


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
        if entry.facts["kind"] == "weapon":
            return []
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


def _repoint(root, utocs, choices, out, job):
    """Change the selected paks and keep every other file set with them."""
    tocs = []
    written, code = set(), 0
    for n, u in enumerate(utocs):
        job.step(template.stem_of(u), done=n, total=len(utocs))
        rel = os.path.relpath(os.path.dirname(u), root)
        with preview.lock_for(u):
            try:
                for pak in repoint.gather(u, [], tocs, []):
                    pak.update(rel=rel, out_root=out)
                    code = max(code, repoint.build(pak, choices, written))
            finally:
                while tocs:
                    tocs.pop().close()
            # A multi-costume mod can include whole paks the user left alone.
            dest = os.path.normpath(os.path.join(out, rel))
            if not os.path.exists(os.path.join(dest, os.path.basename(u))):
                copy_mod(u, dest)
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
    _repoint(root, utocs, choices, out, job)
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
    # Weapon recolours can contain only materials. Check for game packages
    # as well as meshes before treating the export as empty.
    utocs = patch._find_pak_utocs(tmp)
    if not _survey(utocs) and not any(patch.mod_status(u)[1] for u in utocs):
        raise Problem("Nothing came out of it, so nothing was saved. If this "
                      "mod's folder was ever renamed, download the mod again "
                      "and try that copy.")
    made = os.path.join(tmp, os.listdir(tmp)[0])
    elsewhere = {k: t for k, t in choices.items() if t and t != [k[1]]}
    if elsewhere:
        moved = os.path.join(job.temp(), os.path.basename(made))
        _repoint(made, utocs, elsewhere, moved, job)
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
    if name in ("", ".", ".."):
        name = "Mod"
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
    fresh_template = not os.path.exists(os.path.join(stage, template.TEMPLATE))
    if fresh_template:
        code = convert.loose_to_dresscode(stage, analyse.find_mods(stage), True)
        if code is None or code:
            said = [l.strip() for l in job.log if ": " in l]
            raise RuntimeError(said[-1].split(": ", 1)[1] if said else
                               "this mod cannot be turned into a Dresscode mod")
    # Use the converter's classification even for an existing template. The
    # optional parts list is a hint and is absent on round trips.
    mods = analyse.find_mods(stage)
    layout = template.loose_layout(stage, mods)
    costumes = []
    if not layout:
        recolour = convert.recolour_layout(stage, mods)
        if not recolour or recolour[2]:
            raise Problem(recolour[2] if recolour else
                          "Drop a folder containing the whole mod.")
        layout, costumes, _ = recolour
    _name, parts, extras, companions, grouped = layout
    parts, extras = convert.recorded_parts(stage, parts, extras)
    if companions:
        _required, optional = convert.classify_companions(
            [u for _, u in parts], companions)
        extras = sorted(extras + optional)
    meta, outfits = template.read_template(stage, parts)
    variants, edited = convert.resolve_variants(meta, extras, outfits)
    rt = convert.roundtrip.unpack_restore(meta["restore"])
    restore = bool(rt and (rt.get("variants") or rt.get("optionals"))
                   and not edited and not meta["stackable"]
                   and (not convert.roundtrip.needs_sidecar(rt)
                        or os.path.isfile(os.path.join(stage, convert.roundtrip.SIDECAR)))
                   and convert.roundtrip.restore_matches(rt, meta, outfits, extras))
    sources = {os.path.normcase(e.utoc): e.id for e in list(lib.entries.values())}
    for o in outfits:
        u = o.pop("utoc")
        src = os.path.join(root, os.path.relpath(u, stage))
        o.update(pid=_outfit_model(u), source=sources.get(os.path.normcase(src)),
                 picture=bool(o.pop("preview")), pak=template.stem_of(u))
    images = {f"pak:{i}": os.path.relpath(u, stage) for i, u in enumerate(extras)}
    form = dict(name=meta["name"], author=meta["author"],
                description=meta["description"], icon=bool(meta["icon"]),
                category=meta["category"], version=meta["version"],
                stackable=meta["stackable"], outfits=outfits,
                split=len(outfits) > 1 and not grouped, new=fresh_template,
                costumes=[dict(folder=f, name=slots.costume_name(f)) for f in costumes],
                variants=[dict(name=n, parts=[template.stem_of(u) for u in us],
                               outfit=only, description=d) for n, us, only, d in variants],
                parts=[template.stem_of(u) for u in extras],
                weapons=[template.stem_of(u) for u in extras if template.is_weapon_pak(u)],
                picture_keys=list(images),
                pictured=[template.stem_of(u) for u in extras if template.pak_image(u)])
    job.temps.remove(top)               # it outlives this job
    return dict(stage=stage, home=top, entry=entry.id, form=form,
                costume=meta.get("costume"), restore=restore, images=images)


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
    job.harmless = True
    tmp = job.temp()
    stage = os.path.join(tmp, os.path.basename(sketch["stage"]))
    job.step("Preparing the menu")
    shutil.copytree(sketch["stage"], stage)
    if form.get("restore"):
        if not sketch["restore"]:
            raise Problem("This mod has no complete conversion record.")
    else:
        _edit_menu(stage, sketch, form, pictures)
    job.step("Building the mod")
    code = convert.loose_to_dresscode(stage, analyse.find_mods(stage), True,
                                      separate=form.get("split"))
    made = [d for d in os.listdir(tmp) if d.endswith("(Dresscode)")
            and d != os.path.basename(stage)]
    if code != 0 or not made:
        said = [l.strip() for l in job.log if l.strip()]
        raise RuntimeError(said[-1] if said else "the mod did not build")
    made = os.path.join(tmp, made[0])
    make_playable(made, job)
    deliver(made, home_for(entry, options), job, lib)
    shutil.rmtree(sketch["home"], ignore_errors=True)


def _edit_menu(stage, sketch, form, pictures):
    path = os.path.join(stage, template.TEMPLATE)
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    data.pop("restore", None)
    source = sketch["form"]

    def text(value, most=2000):
        return str(value or "").strip()[:most]

    data["name"] = text(form.get("name"), 120)
    if not data["name"]:
        raise Problem("Give the mod a name first.")
    for key in ("author", "category", "version", "description"):
        data[key] = text(form.get(key, source[key]), 2000 if key == "description" else 120)
    if source["costumes"]:
        costume = form.get("costume") or sketch["costume"]
        if costume not in {c["folder"] for c in source["costumes"]}:
            raise Problem("Choose the outfit these colours were made for.")
        data["costume"] = costume
    data["stackable"] = bool(form.get("stackable") and source["outfits"])
    given = {o.get("folder"): o for o in form.get("outfits") or []}
    for o in data.get("outfits") or []:
        key = o["folder"]
        mine = given.get(key, {})
        o["name"] = text(mine.get("name"), 120) or o.get("name", "")
        o["description"] = text(mine.get("description", o.get("description")))
        if key in pictures:
            _picture(os.path.join(stage, key), "preview", pictures[key])
    if "icon" in pictures:
        _picture(stage, "icon", pictures["icon"])
    for key, rel in sketch["images"].items():
        if key in pictures:
            _picture(os.path.dirname(os.path.join(stage, rel)), template.stem_of(rel),
                     pictures[key])

    known = set(source["parts"])
    outfits = {o["folder"] for o in source["outfits"]}
    data["variants"] = []
    if not data["stackable"]:
        for v in form.get("variants", source["variants"]):
            parts = list(dict.fromkeys(v.get("parts") or []))
            name = text(v.get("name"), 120)
            if not name or not parts or not set(parts) <= known:
                raise Problem("Each variant needs a name and at least one available pak.")
            only = v.get("outfit") or []
            if not isinstance(only, list) or not set(only) <= outfits:
                raise Problem("Choose existing outfits for this variant.")
            variant = dict(name=name, parts=parts, description=text(v.get("description")))
            if only:
                variant["outfit"] = only
            data["variants"].append(variant)
    if not outfits and not data["variants"]:
        raise Problem("Keep at least one weapon variant.")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)


def _picture(folder, name, data):
    """The one picture of that name: another format beside it would win."""
    os.makedirs(folder, exist_ok=True)
    for f in template.images_in(folder):
        if os.path.splitext(f)[0].lower() == name:
            os.remove(os.path.join(folder, f))
    with open(os.path.join(folder, name + ".png"), "wb") as f:
        f.write(data)


# ---------------------------------------------------------------------------
# Parts
# ---------------------------------------------------------------------------

def variants(entry, names, direct, job, options, lib):
    """Rewrite only the registration asset. Other outfits may share every mesh."""
    job.harmless = True
    with preview.lock_for(entry.utoc):
        if direct:
            installation.layout(entry)
        plugin = analyse.find_uplugin(entry.utoc)
        if not plugin or library.stamp(entry.utoc) != entry.stamp:
            raise Problem("The costume set changed. Refresh the list and try again.")
        chunk, data, focus = outfit.revise(entry.utoc, names)
        src = os.path.dirname(plugin)
        folder, base = os.path.split(os.path.splitext(entry.utoc)[0])
        stage = job.temp()
        job.step("Writing the costume list")
        toc = iostore.Toc(entry.utoc)
        try:
            repack.write(toc, {chunk: data}, stage, base, folder)
        finally:
            toc.close()
        edited = os.path.join(stage, base + ".utoc")
        job.step("Checking the saved menu")
        if outfit.choices(edited)[1] != [n for n in names if n is not None]:
            raise Problem("The saved costume list could not be verified.")
        job.result(entry.title, entry=focus)
        if direct:
            job.harmless = False
            installation.update(entry, edited, job, lib)
        else:
            made = os.path.join(job.temp(), (convert.folder_name(entry.title) or entry.key) + " (variants)")
            dst = os.path.join(made, os.path.basename(src))
            shutil.copytree(src, dst)
            for ext in TRIPLE:
                shutil.move(os.path.join(stage, base + ext),
                            os.path.join(dst, os.path.relpath(folder, src), base + ext))
            deliver(made, home_for(entry, options), job, lib, entry.title)


def without(entry, off, job, options, lib, cuts=None, masks=None, variant=None, direct=False, focus=None, transfer=None):
    """
    A copy of the mod with parts of its models switched off. `off` is
    {package ID: [part numbers]}, counted in the order the model stores them.
    """
    cuts = cuts or {}
    if not cuts.keys() <= off.keys():
        raise Problem("The models changed. Reopen the editor.")
    if direct:
        installation.layout(entry)
    uplugin = analyse.find_uplugin(entry.utoc)
    if variant and (not uplugin or set(off) - {variant["pid"]}):
        raise Problem("Choose one Dresscode outfit for the new variant.")
    name = convert.folder_name(entry.title) or entry.key
    job.harmless = True
    suffix = " (edited)" if masks else " (parts left out)"
    if transfer:
        suffix = " (transplant)"
    if variant:
        suffix = " (with outfit variant)"
    made = os.path.join(job.temp(), name + suffix)
    job.step("Copying the mod")
    with preview.lock_for(entry.utoc):
        if uplugin:
            src = os.path.dirname(uplugin)
            dst = os.path.join(made, os.path.basename(src))
            shutil.copytree(src, dst)
            utoc = os.path.join(dst, os.path.relpath(entry.utoc, src))
        else:
            utoc = copy_mod(entry.utoc, made)
    job.step("Applying part edits")
    toc = iostore.Toc(utoc)
    new = {}
    try:
        seen = set()
        generated = {}
        index = opacity.Index(toc) if masks or variant else None
        meshes = meshparts.read_container(toc, index)
        if masks:
            planned = opacity.plan(index, meshes, masks, generate=bool(uplugin))
            generated = {index.create[k]: planned.pop(k) for k in list(planned) if k in index.create}
            index.write(planned, new)
        elif variant:
            index.identify(meshes)
        for m in meshes:
            pid = "%016x" % toc.package_id(m["chunk"])
            parts = off.get(pid)
            if parts is None:
                continue
            if pid in seen or m["error"]:
                raise Problem("This model cannot be edited separately.")
            seen.add(pid)
            if any(i < 0 or i >= len(m["parts"]) for i in parts):
                raise Problem("The parts changed. Reopen the editor.")
            if m["further"] is None:
                raise Problem("This model is stored in a way that would bring "
                              "the parts back in the distance, so they cannot "
                              "be left out.")
            if len(parts) >= len(m["parts"]):
                raise Problem("That would leave nothing to see.")
            data = new.get(m["chunk"]) or toc.read(m["chunk"])
            edited, changed = meshparts.apply(
                data, meshparts.wanted(m, set(parts)))
            if cuts.get(pid):
                try:
                    edited = meshparts.remove_pieces(edited, m, cuts[pid])
                except meshparts.Unreadable as ex:
                    raise Problem(str(ex))
            if changed or cuts.get(pid):
                new[m["chunk"]] = edited
        if seen != set(off):
            raise Problem("The models changed. Reopen the editor.")
        if not new and not variant and not generated and not transfer:
            raise Problem("Nothing to change: the mod is like that already.")
        folder, base = os.path.split(os.path.splitext(utoc)[0])
        staged = job.temp()
        if variant:
            # Even an unchanged duplicate needs its own editable coverage
            # textures, or a later fade would also affect the original.
            coverage = {toc.package_id(index.exports[int(p["mask"], 16)])
                        for m in meshes if toc.package_id(m["chunk"]) == int(variant["pid"], 16)
                        for p in m["parts"] if p.get("mask") and p["mask"] not in index.create}
            new_pid = outfit.write(toc, new, variant, folder, base, staged, job, coverage, generated, transfer)
        elif generated or transfer:
            outfit.write(toc, new, None, folder, base, staged, job, set(), generated, transfer)
        else:
            repack.write(toc, new, staged, base, folder, copy_pak=False)
    finally:
        toc.close()
    for ext in TRIPLE if variant or generated else (".utoc", ".ucas"):
        shutil.move(os.path.join(staged, base + ext),
                    os.path.join(folder, base + ext))
    make_playable(made, job)
    if variant:
        choices, labels = outfit.choices(utoc)
        if not labels or choices.get(new_pid) != (variant["name"] if variant.get("replace") else variant["name"].strip()):
            raise Problem("The finished plugin did not contain the new outfit.")
        job.result(choices[new_pid], entry=new_pid)
    elif transfer:
        job.result(entry.title, entry=transfer[1]["pid"])
    elif direct and focus:
        choices, _ = outfit.choices(utoc)
        if focus not in choices:
            raise Problem("The edited outfit is missing from the saved menu.")
        job.result(choices[focus], entry=focus)
    if direct:
        job.harmless = False
        installation.update(entry, utoc, job, lib)
    else:
        deliver(made, home_for(entry, options), job, lib, entry.title)
