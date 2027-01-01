"""Append a selectable outfit to a copy of an existing Dresscode plugin."""
from collections import defaultdict
from pathlib import Path
import re
import struct
from types import SimpleNamespace

import cityhash
import conheader
import iostore
import pakfile
import pkgedit
import rename
import tagged
import zen
from formats import assetreg, mkdc, moddata
from gui import library, preview
from gui.server import Problem


def choices(utoc):
    """Offer only direct mesh entries, never a weapon or actor-based toggle."""
    mod = preview.open_mod(utoc)
    menus = []
    for pid, classes in mod.classes.items():
        if library.OUTFITS in classes:
            data = mod.package(pid)
            if not moddata._is_menu_list(data):
                menus.append(moddata.read_outfits(data))
    if len(menus) != 1:
        return {}, []
    rows = menus[0]
    return {"%016x" % cityhash.package_id(library.package_of(r["skeletal_mesh"])): r["name"]
            for r in rows if r["skeletal_mesh"] and not r["actor"]}, [r["name"] for r in rows]


def _label(text):
    if text.isascii():
        return tagged._fstring(text)
    raw = (text + "\0").encode("utf-16-le")
    return struct.pack("<i", -(len(raw) // 2)) + raw


def _append(data, source, label, path):
    """Copy one tagged row, preserving the author's preview and custom fields."""
    rows = moddata.read_outfits(data)
    if not label or len(label) > 72 or not label.isprintable():
        raise Problem("Give the outfit a name of up to 72 characters.")
    if any(r["name"].strip().casefold() == label.casefold() for r in rows):
        raise Problem("That outfit name is already in this menu.")
    z = zen.ZenPackage(data)
    if len(z.exports) != 1:
        raise Problem("This costume list has multiple exports.")
    reader = tagged.Reader(data, z.export_data_start(), z)
    for start, tag, typ, inner, end in tagged.fields(reader, len(data)):
        if tag == moddata.CHARACTER_DATA and typ == "ArrayProperty" and inner == "StructProperty":
            break
    else:
        raise Problem("No editable outfit list found.")
    count_at = reader.o
    count = reader.i32()
    inner_at = reader.o
    if (count != len(rows) or reader.name() != tag or reader.name() != "StructProperty"
            or reader.i32() != end - (inner_at + 49)):
        raise Problem("This outfit list uses an unfamiliar format.")
    reader.o = inner_at + 49
    for _ in range(source):
        tagged.read_properties(reader, end)
    first = reader.o
    edits = []
    names = list(z.names)
    for name in (library.package_of(path), path):
        if name not in names:
            names.append(name)

    def grow(buf, at, extra):
        struct.pack_into("<I", buf, at, struct.unpack_from("<I", buf, at)[0] + extra)

    # The final row ends in an eight-byte None terminator.
    for outer, key, kind, _, stop in tagged.fields(reader, end + 1):
        field = tagged.base_field(key)
        if kind != "StructProperty" or field not in ("GeneralData", "SkeletalMeshData"):
            continue
        for pos, sub, t, meta, finish in tagged.fields(reader, stop):
            if field == "GeneralData" and tagged.base_field(sub) == "Name" and t == "StrProperty":
                edits.append((outer, pos, reader.o, finish, _label(label)))
            if (field == "SkeletalMeshData" and tagged.base_field(sub) == "SkeletalMesh"
                    and meta == "SoftObjectPath"):
                edits.append((outer, pos, reader.o, finish, struct.pack("<IIi", names.index(path), 0, 0)))
    if len(edits) != 2 or reader.o > end:
        raise Problem("The source outfit has no editable name or mesh path.")
    row = bytearray(data[first:reader.o])
    for outer, pos, a, b, value in reversed(edits):
        delta = len(value) - (b - a)
        grow(row, outer - first + 16, delta)
        grow(row, pos - first + 16, delta)
        row[a-first:b-first] = value
    out = bytearray(data[:end] + row + data[end:])
    grow(out, z.exp_off + 8, len(row))
    grow(out, start + 16, len(row))
    grow(out, inner_at + 16, len(row))
    grow(out, count_at, 1)
    result = pkgedit.rewrite(bytes(out), names=names)
    expected = rows + [dict(rows[source], name=label, skeletal_mesh=path)]
    if moddata.read_outfits(result) != expected:
        raise Problem("The new outfit could not be verified.")
    return result


def _pak(path, assets):
    mount, seed, entries = pakfile.read_entries(path.read_bytes(), iostore.oodle_decompress)
    matches = [i for i, (key, _) in enumerate(entries) if key.lower() == "assetregistry.bin"]
    if len(matches) != 1:
        raise Problem("The plugin has no separate asset registry.")
    i = matches[0]
    key, data = entries[i]
    entries[i] = key, assetreg.build(assets, existing=data)
    return pakfile.build_plugin(mount, entries, compressor=iostore.oodle_compress, seed=seed)


def write(toc, edited, variant, folder, base, staged, job):
    """Keep original packages. Fork just the mesh and dependency chains
    leading to changed masks, so the original outfit stays independent."""
    source = int(variant["pid"], 16)
    label = str(variant["name"]).strip()
    job.step("Reading the Dresscode menu")
    # Keep the original payloads for the writer so each large mesh is read
    # only once during assembly. The much larger texture bulks stay on disk.
    packages, merged, menus, refs, exports = {}, {}, [], {}, {}
    for i, cid in enumerate(toc.chunk_ids):
        if cid[11] != 2:
            continue
        pid = toc.package_id(i)
        data = toc.read(i)
        z = zen.ZenPackage(data)
        packages[pid] = dict(chunk=i, name=pkgedit.package_name_of(z),
                             exports=[pkgedit.export_object_path(z, e) for e in z.exports])
        merged[pid] = dict(name=packages[pid]["name"], data=data, bulks=[])
        if any(e["cls"] == library.OUTFITS for e in z.exports) and not moddata._is_menu_list(data):
            menus.append(pid)
        refs[pid] = z.imports
        for e in z.exports:
            if e["gimp"] != cityhash.NULL_INDEX:
                exports[e["gimp"]] = pid
    meta = conheader.store_meta(toc, packages)
    flags = conheader.store_flags(toc)
    if set(meta) != set(packages) or source not in packages:
        raise Problem("The plugin's package list has changed.")
    plugin = packages[source]["name"].split("/")[1]
    if not re.fullmatch(r"[\w.-]+", plugin) or plugin in (".", ".."):
        raise Problem("This plugin uses an unsupported content path.")
    for pid, pkg in packages.items():
        if not pkg["name"].lower().startswith("/" + plugin.lower() + "/"):
            raise Problem("This mod combines multiple plugin roots. Save an edited copy instead.")
        exp, bun, deps = meta[pid]
        merged[pid].update(deps=deps, exp=exp, bun=bun, flags=flags.get(pid, 0))
    for i, cid in enumerate(toc.chunk_ids):
        if cid[11] in (3, 4) and toc.package_id(i) in merged:
            merged[toc.package_id(i)]["bulks"].append((cid, toc, i))
        elif cid[11] not in (2, 10):
            raise Problem("This plugin contains extra files that cannot be copied safely.")
    if len(menus) != 1:
        raise Problem("Choose a Dresscode mod with a single costume list.")
    menu = merged[menus[0]]
    rows = moddata.read_outfits(menu["data"])
    row = next((i for i, r in enumerate(rows) if not r["actor"] and r["skeletal_mesh"]
                and cityhash.package_id(library.package_of(r["skeletal_mesh"])) == source), None)
    if row is None:
        raise Problem("Choose a model listed as a Dresscode outfit.")

    parents = defaultdict(set)
    reachable, pending = set(), [source]
    while pending:
        pid = pending.pop()
        if pid in reachable:
            continue
        reachable.add(pid)
        for obj in refs[pid]:
            if obj in exports:
                dep = exports[obj]
                parents[dep].add(pid)
                pending.append(dep)
    private = {toc.package_id(i) for i in edited} | {source}
    if not private <= reachable:
        raise Problem("Some edits belong to another outfit. Select one outfit for this variant.")
    pending = list(private)
    while pending:
        for parent in parents[pending.pop()] - private:
            private.add(parent)
            pending.append(parent)
    number = len(rows) + 1
    while True:
        root = f"/{plugin}/OutfitEdits/V{number}/"
        if not any(p["name"].lower().startswith(root.lower()) for p in packages.values()):
            break
        number += 1
    moves = {packages[p]["name"].lower(): root + f"{p:016x}/" + packages[p]["name"].split("/")[-1]
             for p in private}
    maps = rename.build_maps(packages, moves)
    ids = maps[0]
    if set(ids.values()) & set(merged) or len(set(ids.values())) != len(private):
        raise Problem("A package with the new outfit's name already exists.")
    assets = []
    classes = {preview.skm.SKELETAL_MESH: "SkeletalMesh", preview.TEXTURE2D: "Texture2D",
               preview.MATERIAL_INSTANCE: "MaterialInstanceConstant"}
    for pid in sorted(private):
        old = merged[pid]
        name = moves[old["name"].lower()]
        data = edited.get(packages[pid]["chunk"], old["data"])
        data = rename.rewrite_package(data, old["name"], moves, maps)
        bulks = []
        for cid, _, i in old["bulks"]:
            bid = ids[pid].to_bytes(8, "little") + cid[8:]
            bulks.append((bid, edited[i]) if i in edited else (bid, toc, i))
        merged[ids[pid]] = dict(old, name=name, data=data, bulks=bulks,
                                deps=[ids.get(k, k) for k in old["deps"]])
        for e in zen.ZenPackage(data).exports:
            if e["cls"] in classes:
                assets.append(dict(object_path=name+"."+e["name"], package_name=name,
                                   package_path=name.rsplit("/", 1)[0], asset_name=e["name"],
                                   class_name=classes[e["cls"]], tags=[]))
    path = rename.map_path(rows[row]["skeletal_mesh"], moves)
    if not any(a["object_path"].lower() == path.lower() for a in assets):
        raise Problem("The outfit does not point to a standalone mesh.")
    menu["data"] = _append(menu["data"], row, label, path)
    pak = _pak(Path(folder, base + ".pak"), assets)
    hdr, order = mkdc._container_header(toc.container_id, merged)
    build = SimpleNamespace(plugin=plugin, merged=merged, tick=job.step, template_toc=toc)
    directory, stem, _, _ = mkdc._write_container(
        build, toc.container_id, toc.mount, hdr, order, staged)
    target = Path(staged, base + ".utoc")
    for ext in (".utoc", ".ucas"):
        Path(directory, stem + ext).replace(target.with_suffix(ext))
    target.with_suffix(".pak").write_bytes(pak)
    errors = rename.verify(str(target))
    if errors:
        raise Problem("The new plugin failed verification. " + errors[0])
    return "%016x" % ids[source]
