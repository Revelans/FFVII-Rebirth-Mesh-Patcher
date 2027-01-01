"""Read-only reports for a single library entry, independent of the 3D stage."""

from collections import Counter
from itertools import count
import os

import deps
import iostore
import patch
from meshedit import meshparts

from gui import opacity, outfit, preview
from gui.server import Problem


def pieces(entry, pid, section, grid=None):
    with preview.lock_for(entry.utoc):
        data = preview.open_mod(entry.utoc).package(pid)
    if data:
        payload, _ = preview._payload(data)
        if payload:
            try:
                mesh = meshparts.read_export(payload, 0, payload, {})
                found = meshparts.pieces(payload, mesh, section)
                if grid and len(found["groups"]) > 1:
                    bounds = opacity.regions(payload, mesh, section, found)
                    if bounds is not None:
                        for group in found["groups"]:
                            group["separate"] = True
                return found
            except meshparts.Unreadable as ex:
                raise Problem(str(ex))
    raise Problem("The model changed. Reopen the editor.")


def inspect(entry):
    """The same scan and dependency checks as patch.py --debug."""
    report = dict(file=os.path.basename(entry.utoc), meshes=[],
                  old_game=patch.MODE is patch.BACKWARD)
    with preview.lock_for(entry.utoc):
        try:
            toc, found = patch.scan(entry.utoc)
        except Exception as ex:
            report["error"] = str(ex)
            return report
        try:
            for mesh in found:
                if mesh["chunk"] >= 0:
                    mesh["pid"] = "%016x" % toc.package_id(mesh["chunk"])
            report["meshes"] = found
            missing, unknown = deps.missing_imports(toc, deps.installed_ids())
        finally:
            toc.close()
    report.update(missing=missing, unresolved=[f"{i:#x}" for i in sorted(unknown)])
    return report


def parts(entry):
    """List even the models without previews. Keep offsets on the server."""
    choices, names = {}, []
    with preview.lock_for(entry.utoc):
        if entry.plugin:
            try:
                choices, names = outfit.choices(entry.utoc)
            except Exception:
                pass  # An unfamiliar menu can still have editable meshes.
        toc = iostore.Toc(entry.utoc)
        try:
            index = opacity.Index(toc)
            meshes = meshparts.read_container(toc, index)
            index.identify(meshes, generate=bool(choices))
            for mesh in meshes:
                for i, p in enumerate(mesh["parts"]):
                    if p.get("saved"):
                        p["split"] = opacity.restore(toc.read(mesh["chunk"]), mesh, i, p["saved"])
                mesh["pid"] = "%016x" % toc.package_id(mesh["chunk"])
        finally:
            toc.close()

    packages = Counter(m["pid"] for m in meshes)
    numbers = count(1)
    result = []
    for m in meshes:
        if m["pid"] in (entry.facts or {}).get("unused", ()):
            continue
        issue = m["error"]
        if not issue and m["further"] is None:
            issue = "Hidden parts could reappear at a distance."
        elif not issue and not m["parts"]:
            issue = "This model has no parts."
        # Match devtools/parts.py's flat numbering, including when two
        # exports share a package. The GUI saves by package ID, so it
        # cannot safely change just one of those exports.
        rows = [dict(number=next(numbers), slot=p["slot"], material=p["material"],
                     mask=p.get("mask"), split=p.get("split"), opacity=p.get("opacity", 100), grid=p.get("grid"),
                     triangles=p["triangles"], disabled=p["disabled"])
                for p in m["parts"]] if not issue else []
        if not issue and packages[m["pid"]] > 1:
            issue = "This package stores several models that cannot be edited separately."
        result.append(dict(pid=m["pid"], name=m["export"], path=m["package"] or m["path"],
                           outfit=choices.get(m["pid"]), parts=rows, issue=issue,
                           split=bool(m.get("buffers"))))
    return dict(meshes=result, outfitNames=names)
