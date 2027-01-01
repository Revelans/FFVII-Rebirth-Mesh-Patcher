"""
meshparts.py -- reads a mod's model as a list of parts, and switches parts off.

A skeletal mesh is stored as RENDER SECTIONS: runs of triangles that share one
material slot. Those slots are what a costume is made of -- the author names
them, usually following the game's own naming convention, so the section
list reads as a list of the pieces the costume is made of.

Each section ends with a `bDisabled` flag, which is the engine's own per-section
"do not draw this". Setting it is a FOUR BYTE edit that changes no offset, no
length and no checksum input beyond the chunk itself -- the geometry stays in
the file, so switching a part back on is the same edit in reverse. That is why
this is the lever used here rather than deleting triangles: nothing is lost, and
a wrong guess costs a rebuild rather than the model.

LEVELS OF DETAIL
----------------
The parts listed are those of the first level, the one seen up close. The levels
further out are simpler versions of the same pieces on the same material slots,
so each of their sections follows the parts that share its slot: `wanted` works
out every flag to set. A mesh whose levels cannot all be found is reported with
`further` as None and must not be edited -- a part switched off up close alone
would reappear as the camera pulls back, which looks like the tool being broken.
"""

import hashlib
import struct

import matpack
import pkgedit
import zen

from meshedit import meshfix
from meshedit import skm


class Unreadable(Exception):
    """This package holds a mesh we cannot describe -- reported, never guessed."""


def _slot_table(data, resolve):
    """{slot index: (slot name, material package, import)} for one mesh package."""
    out = {}
    for i, (slot, imp, _off) in enumerate(matpack.material_slots(data)):
        target = resolve.get(imp)
        out[i] = (slot, target[0] if target else "", imp)
    return out


# What stands between the active bones of a level the game streams and the next
# level: its counts, a table of where each buffer sits, and four numbers more.
_STREAMED = 25 + 36 * 4 + 16


def _further(payload, first, n_lods):
    """
    [(material slot, flag offset)] for the sections of every level after the
    first, or None if one of them cannot be found.
    """
    out, o = [], first
    try:
        for k in range(n_lods):
            lod = skm.parse_level_header(payload, o)
            has_dup, end = meshfix.detect_dup_verts(
                payload, lod["sections_at"], lod["n_sections"])
            at = lod["sections_at"]
            for _ in range(lod["n_sections"]):
                sec, layout = meshfix.parse_section_bounds(payload, at, has_dup)
                if meshfix.u32(payload, layout["dup_end"]) > 1:
                    return None
                if k:
                    out.append((sec["material_index"], layout["dup_end"]))
                at = layout["end"]
            if not lod["n_sections"]:
                return None
            if k == n_lods - 1:
                return out
            if lod["inlined"]:
                size_at = meshfix._walk_vertex_buffers(payload, end)["size_at"]
                o = size_at + 4 + meshfix.u32(payload, size_at)
            else:
                o = end + 4 + 2 * meshfix.u32(payload, end) + _STREAMED
    except (ValueError, IndexError, TypeError, struct.error):
        return None


def read_export(data, payload_start, payload, slots):
    """The parts of one skeletal mesh export. Raises Unreadable if it will not
    describe itself."""
    try:
        after, info = skm.parse_head(payload, 0, len(payload), skm.NoNames(),
                                     verbose=False)
        lod = skm.parse_lod_header(payload, after)
        has_dup, _end = meshfix.detect_dup_verts(payload, lod["sections_at"],
                                                 lod["n_sections"])
    except Exception as ex:
        raise Unreadable(str(ex))

    parts = []
    o = lod["sections_at"]
    for _s in range(lod["n_sections"]):
        try:
            sec, layout = meshfix.parse_section_bounds(payload, o, has_dup)
        except Exception as ex:
            raise Unreadable(f"section {_s} did not parse: {ex}")
        slot, material, imp = slots.get(sec["material_index"], ("", "", None))
        flag_at = payload_start + layout["dup_end"]
        parts.append(dict(
            start=sec["base_index"],
            slot_index=sec["material_index"],
            slot=slot or f"slot {sec['material_index']}",
            material=material,
            material_id=imp,
            triangles=sec["n_triangles"],
            vertices=sec["n_vertices"],
            disabled=bool(struct.unpack_from("<I", data, flag_at)[0]),
            flag_at=flag_at,
        ))
        o = layout["end"]
    further = _further(payload, lod["first_level"], lod["n_lods"])
    if further is not None:
        further = [(payload_start + at,
                    [k for k, p in enumerate(parts) if p["slot_index"] == slot])
                   for slot, at in further]
    buffers = None
    if lod["n_lods"] == 1 and lod["inlined"]:
        buf = meshfix._walk_vertex_buffers(payload, o)
        if (buf and buf["n_index"] == sum(p["triangles"] for p in parts) * 3
                and buf["pos_at"] + 12 * buf["n_verts"] <= len(payload)
                and struct.unpack_from("<II", payload, buf["pos_at"] - 8)
                == (12, buf["n_verts"])):
            buffers = (payload_start + buf["index_at"], buf["index_size"],
                       payload_start + buf["pos_at"], buf["n_verts"])
    return dict(n_lods=lod["n_lods"], old_format=has_dup, parts=parts, buffers=buffers,
                further=further)


def pieces(data, mesh, section):
    """Connected triangles, largest first. Weld exact positions across UV
    and normal seams. Runs are relative to this section, in triangles."""
    if not mesh.get("buffers") or not 0 <= section < len(mesh["parts"]):
        raise Unreadable("This model cannot be split safely.")
    start, width, pos, count = mesh["buffers"]
    part = mesh["parts"][section]
    start += part["start"] * width
    view = memoryview(data)
    indices = view[start:start + part["triangles"] * 3 * width]
    stamp = hashlib.sha256(view[pos:pos + count * 12])
    stamp.update(indices)
    parent, welded = {}, {}

    def root(v):
        if v not in parent:
            if v >= count:
                raise Unreadable("Invalid vertex in this part.")
            key = struct.unpack_from("<fff", data, pos + v * 12)
            parent[v] = welded.setdefault(key, v)
        while v != parent[v]:
            parent[v] = parent[parent[v]]
            v = parent[v]
        return v

    triangle = struct.Struct("<3H" if width == 2 else "<3I")
    for a, b, c in triangle.iter_unpack(indices):
        if a != b and a != c and b != c:
            r = root(a)
            parent[root(b)] = r
            parent[root(c)] = r
    groups = {}
    for i, (a, b, c) in enumerate(triangle.iter_unpack(indices)):
        if a == b or a == c or b == c:
            continue  # already removed in a previous copy
        group = groups.setdefault(root(a), dict(count=0, runs=[]))
        group["count"] += 1
        runs = group["runs"]
        if runs and runs[-1] == i:
            runs[-1] += 1
        else:
            runs.extend((i, i + 1))
    return dict(stamp=stamp.hexdigest(),
                groups=sorted(groups.values(), key=lambda g: -g["count"]))


def remove_pieces(data, mesh, cuts):
    """Collapse omitted triangles in place. Never trust client byte offsets."""
    out = bytearray(data)
    for section, selection in cuts.items():
        found = pieces(data, mesh, section)
        groups = found["groups"]
        hidden = set(selection["hidden"])
        if (selection["stamp"] != found["stamp"] or not hidden
                or len(hidden) >= len(groups) or min(hidden) < 0
                or max(hidden) >= len(groups)):
            raise Unreadable("The pieces changed. Reopen the editor.")
        start, width, _, _ = mesh["buffers"]
        start += mesh["parts"][section]["start"] * width
        for k in hidden:
            runs = iter(groups[k]["runs"])
            for first, end in zip(runs, runs):
                at = start + first * 3 * width
                out[at:start + end * 3 * width] = data[at:at + width] * (3 * (end - first))
    return bytes(out)


def wanted(mesh, off):
    """
    What `apply` needs to leave out the parts numbered `off` (counted from 0, in
    the order the mesh lists them) at every level of detail. A section further
    out goes only when every part it stands for goes.
    """
    out = {p["flag_at"]: k in off for k, p in enumerate(mesh["parts"])}
    for flag_at, stands_for in mesh["further"]:
        if stands_for:
            out[flag_at] = all(k in off for k in stands_for)
    return out


def _mesh_index(toc, index=None):
    chunks, resolve = [], {}
    for i in range(toc.n):
        if toc.chunk_ids[i][11] != 2:
            continue
        try:
            pkg = zen.ZenPackage(toc.read(i, toc.block_size))
        except Exception:
            try:
                pkg = zen.ZenPackage(toc.read(i))
            except Exception:
                if index:
                    index.incomplete = True
                continue
        if index:
            index.record(i, pkg)
        if any(e["cls"] == skm.SKELETAL_MESH for e in pkg.exports):
            chunks.append(i)
        try:
            matpack.index_objects(resolve, pkg)
        except Exception:
            continue
    return chunks, resolve


def read_container(toc, index=None):
    """
    Every skeletal mesh in a container, described as parts.

    Returns [dict(chunk, path, export, n_lods, old_format, parts, further)]
    plus, for anything that would not parse, a record carrying `error` instead
    of parts.
    Never raises for one bad package -- a mod with three good meshes and one
    odd one is still worth working on.
    """
    out = []
    chunks, resolve = _mesh_index(toc, index)
    for i in chunks:
        try:
            data = toc.read(i)
            pkg = zen.ZenPackage(data)
        except Exception:
            continue
        path = toc.paths.get(i) or f"chunk {i}"
        try:
            package = pkgedit.package_name_of(pkg)
        except Exception:
            package = ""
        try:
            slots = _slot_table(data, resolve)
        except Exception:
            slots = {}
        offset = pkg.export_data_start()
        for e in pkg.exports:
            if e["cls"] != skm.SKELETAL_MESH:
                offset += e["size"]
                continue
            payload = data[offset:offset + e["size"]]
            record = dict(chunk=i, path=path, package=package, export=e["name"],
                          parts=[], further=None, n_lods=1, old_format=False,
                          error=None)
            try:
                record.update(read_export(data, offset, payload, slots))
            except Unreadable as ex:
                record["error"] = str(ex)
            out.append(record)
            offset += e["size"]
    return out


def apply(data, wanted):
    """
    `data` with each part's bDisabled set as `wanted` says.

    `wanted` is {flag offset: True/False}. Returns (new bytes, changed count);
    the bytes are the input unchanged when nothing differs, so a caller can tell
    "no edit needed" from "edited" without comparing megabytes.
    """
    changed = 0
    out = bytearray(data)
    for off, off_state in wanted.items():
        now = struct.unpack_from("<I", out, off)[0]
        want = 1 if off_state else 0
        if now != want:
            struct.pack_into("<I", out, off, want)
            changed += 1
    return (bytes(out) if changed else data), changed
