"""Install one costume container, keeping removed and replaced files out of the scan."""
import json
import os
import shutil
import tempfile
from pathlib import Path

import patch
from formats import analyse
from gui import library, preview
from gui.server import Problem

EXTENSIONS = (".utoc", ".ucas", ".pak")


def storage():
    return Path(patch.config.GAME_DIR) / "End" / "Mesh Patcher"


def files(toc):
    return [toc.with_suffix(ext) for ext in EXTENSIONS if toc.with_suffix(ext).is_file()]


def plain(path):
    # A junction inside the game can point at an unrelated library.
    if path.resolve() != path.absolute():
        raise Problem("This folder uses a link. Manage it with the tool that created it.")


def layout(entry):
    if not patch._game_present():
        raise Problem("Choose the game folder in Settings first.")
    if patch._is_dresscode(entry.key):
        raise Problem("Manage the Dresscode framework separately from costumes.")
    toc = Path(entry.utoc)
    if not entry.stamp or library.stamp(entry.utoc) != entry.stamp:
        raise Problem("The files have changed. Refresh the list and reopen the mod.")
    plugin = analyse.find_uplugin(entry.utoc)
    root = Path(patch.config.MODS_DIR if plugin else patch.config.MODS_PAKS_DIR)
    plain(root)
    plain(storage())
    if plugin:
        descriptor = Path(plugin)
        src = descriptor.parent
        if (toc.parent != src / "Content/Paks/WindowsNoEditor"
                or len(list(src.glob("*.uplugin"))) != 1
                or list(src.rglob("*.utoc")) != [toc]):
            raise Problem("This plugin has a custom layout or multiple mod files. Manage its folder manually.")
        dest = root / src.name
        if any(patch._is_dresscode(n) or patch._is_skipped(n)
               for n in (src.name, descriptor.stem)):
            raise Problem("This folder is reserved. Manage it separately.")
    else:
        src = toc.parent
        dest = root
        if entry.plugin or (not entry.origin and patch.mod_source(entry.utoc) == "mods"):
            raise Problem("This plugin is missing its descriptor. Check the original download.")
    if not entry.origin:
        if (plugin and dest != src) or root not in toc.parents:
            raise Problem("This mod is outside the expected game folder. Refresh the list.")
        plain(src)
        for file in files(toc):
            plain(file)
    return toc, src, dest, plugin


def publish(lib, job, toc, removed=None):
    patch._avail = None
    found = patch.find_mods()
    preview.stock_the_shelf(list(found.values()))
    if removed:
        lib.remove([removed])
        job.made = lib.add_drop(job.out, patch.find_mods([job.out]), job.out)
    else:
        match = {k: u for k, u in found.items() if Path(u) == toc}
        job.made = lib.add_drop(None, match, None)
    lib.save()


def relocate(pairs):
    """Rename on the same volume. Roll back completed moves if a file is in use."""
    moved = []
    try:
        for old, new in pairs:
            if os.path.lexists(new):
                raise Problem("Files already exist there. Uninstall the existing mod first.")
            old.rename(new)
            moved.append((old, new))
    except Exception:
        for old, new in reversed(moved):
            new.rename(old)
        raise


def keep(category, name):
    parent = storage() / category
    parent.mkdir(parents=True, exist_ok=True)
    plain(parent)
    return Path(tempfile.mkdtemp(prefix=name + " - ", dir=parent))


def manage(entry, job, lib, install):
    if bool(entry.origin) != install:
        raise Problem("Refresh the list to check where this mod is.")
    with preview.lock_for(entry.utoc):
        toc, src, dest, plugin = layout(entry)
        if install:
            if entry.state not in ("patched", "none", "needs_fix"):
                raise Problem("Check compatibility before installing.")
            for other in patch.find_mods().values():
                if Path(other).name.casefold() == toc.name.casefold():
                    raise Problem("A mod with that file name is already installed. Uninstall it first.")
            job.step("Preparing the game files")
            # Install only the selected container and its content descriptor.
            storage().mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=storage()) as tmp:
                stage = Path(tmp)
                if plugin:
                    desc = Path(plugin)
                    data = json.loads(desc.read_text(encoding="utf-8-sig"))
                    if data.get("Modules") or data.get("PreBuildSteps") or data.get("PostBuildSteps"):
                        raise Problem("This plugin contains code. Follow its author's installation instructions.")
                    if any(p.suffix.lower() in (".dll", ".ini", ".sig", ".pak", ".ucas")
                           and p not in files(toc) for p in src.rglob("*")):
                        raise Problem("This plugin has extra game files. Follow its author's installation instructions.")
                    shutil.copy2(desc, stage)
                candidate = stage / toc.relative_to(src)
                candidate.parent.mkdir(parents=True, exist_ok=True)
                for file in files(toc):
                    shutil.copy2(file, candidate.parent)
                if entry.state == "needs_fix":
                    job.step("Preparing the copy for your game version")
                    patch.patch_mod(entry.key, str(candidate), no_backup=True)
                if library.trouble_with(str(candidate)) or patch.mod_status(str(candidate))[0] not in ("patched", "none"):
                    raise Problem("The copied files failed the compatibility check.")
                job.step("Installing")
                target = dest / toc.relative_to(src)
                if plugin:
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    relocate([(stage, dest)])
                else:
                    dest.mkdir(parents=True, exist_ok=True)
                    if any(os.path.lexists(target.with_suffix(ext)) for ext in EXTENSIONS):
                        raise Problem("A file with this name is already installed.")
                    relocate([(f, dest / f.name) for f in files(candidate)])
            job.out = str(dest)
            publish(lib, job, target)
        else:
            job.step("Moving the mod out of the game folders")
            saved = keep("Removed", src.name if plugin else toc.stem)
            relocate([(src, saved / src.name)] if plugin else
                     [(f, saved / f.name) for f in files(toc)])
            job.out = str(saved)
            publish(lib, job, None, entry.id)


def update(entry, edited, job, lib):
    if entry.origin:
        raise Problem("Choose the installed mod to update it.")
    with preview.lock_for(entry.utoc):
        toc, src, _, plugin = layout(entry)
        job.step("Keeping a backup of the installed mod")
        saved = keep("Backups", src.name if plugin else toc.stem)
        job.out = str(saved)
        if plugin:
            shutil.copytree(src, saved / src.name, symlinks=True)
        else:
            for file in files(toc):
                shutil.copy2(file, saved)
        with tempfile.TemporaryDirectory(dir=storage()) as tmp:
            stage = Path(tmp)
            pairs = []
            for file in files(Path(edited)):
                dest = toc.parent / file.name
                if dest.exists():
                    pairs.append((dest, stage / ("old-" + dest.name)))
                pairs.append((Path(shutil.copy2(file, stage)), dest))
            job.step("Updating the installed mod")
            relocate(pairs)
        publish(lib, job, toc)
