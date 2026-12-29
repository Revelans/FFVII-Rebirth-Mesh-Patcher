"""Read-only reports for a single library entry, independent of the 3D stage."""

from collections import Counter
from itertools import count
import os

import deps
import iostore
import patch
from meshedit import meshparts

from gui import preview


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
        finally:
            toc.close()
        missing, unknown = deps.missing_requirements(entry.utoc, deps.installed_ids())
    report.update(missing=missing, unresolved=[f"{i:#x}" for i in sorted(unknown)])
    return report


def parts(entry):
    """List even the models without previews. Keep offsets on the server."""
    with preview.lock_for(entry.utoc):
        toc = iostore.Toc(entry.utoc)
        try:
            meshes = meshparts.read_container(toc)
            for mesh in meshes:
                mesh["pid"] = "%016x" % toc.package_id(mesh["chunk"])
        finally:
            toc.close()

    packages = Counter(m["pid"] for m in meshes)
    numbers = count(1)
    result = []
    for m in meshes:
        issue = m["error"]
        if not issue and m["further"] is None:
            issue = "Hidden parts could reappear at a distance."
        elif not issue and not m["parts"]:
            issue = "This model has no parts."
        # Match devtools/parts.py's flat numbering, including when two
        # exports share a package. The GUI saves by package ID, so it
        # cannot safely change just one of those exports.
        rows = [dict(number=next(numbers), slot=p["slot"], material=p["material"],
                     triangles=p["triangles"], disabled=p["disabled"])
                for p in m["parts"]] if not issue else []
        if not issue and packages[m["pid"]] > 1:
            issue = "This package stores several models that cannot be edited separately."
        result.append(dict(pid=m["pid"], name=m["export"], path=m["package"] or m["path"],
                           parts=rows, issue=issue))
    return dict(meshes=result)
