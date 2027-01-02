"""Append a selectable outfit to a copy of an existing Dresscode plugin."""
from collections import defaultdict
from contextlib import ExitStack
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
    """Offer outfits with one identifiable mesh."""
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
    return {"%016x" % pid: r["name"] for r in rows
            if (pid := library.outfit_mesh(mod, r)) is not None}, [r["name"] for r in rows]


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
    return _change(data, source, label, path)


def _change(data, source, label, path=None, replace=False):
    """Append a clone or edit one menu row, including shared mesh paths."""
    rows = moddata.read_outfits(data)
    prop, key_name = ("Actor", "actor") if rows[source]["actor"] else ("SkeletalMesh", "skeletal_mesh")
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
    for name in (library.package_of(path), path) if path else ():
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
            if (path and field == "SkeletalMeshData" and tagged.base_field(sub) == prop
                    and meta == "SoftObjectPath"):
                edits.append((outer, pos, reader.o, finish, struct.pack("<IIi", names.index(path), 0, 0)))
    if (label and len(edits) != (2 if path else 1)) or reader.o > end:
        raise Problem("The source outfit has no editable name or mesh path.")
    row = bytearray(data[first:reader.o])
    for outer, pos, a, b, value in reversed(edits):
        delta = len(value) - (b - a)
        grow(row, outer - first + 16, delta)
        grow(row, pos - first + 16, delta)
        row[a-first:b-first] = value
    expected = rows.copy()
    last = reader.o
    if path and replace:
        expected[source] = dict(rows[source], name=label, **{key_name: path})
    elif path:
        first = last = end
        expected.append(dict(rows[source], name=label, **{key_name: path}))
    elif label:
        expected[source] = dict(rows[source], name=label)
    else:
        row.clear()
        del expected[source]
    out = bytearray(data[:first] + row + data[last:])
    for at in (z.exp_off + 8, start + 16, inner_at + 16):
        grow(out, at, len(out) - len(data))
    grow(out, count_at, len(expected) - len(rows))
    result = pkgedit.rewrite(bytes(out), names=names) if path else bytes(out)
    if moddata.read_outfits(result) != expected:
        raise Problem("The updated costume list could not be verified.")
    return result


def revise(utoc, changes):
    """Address menu rows by position because variants can share a mesh."""
    mod = preview.open_mod(utoc)
    menus = [pid for pid, classes in mod.classes.items()
             if library.OUTFITS in classes and not moddata._is_menu_list(mod.package(pid))]
    if len(menus) != 1:
        raise Problem("This plugin needs a single costume list.")
    pid = menus[0]
    data = mod.package(pid)
    rows = moddata.read_outfits(data)
    if not isinstance(changes, list) or len(changes) != len(rows):
        raise Problem("The menu changed. Reopen the variant editor.")
    active, names, edits = [], [], {}
    for i, (row, value) in enumerate(zip(rows, changes)):
        if value is not None and not isinstance(value, str):
            raise Problem("Invalid variant name.")
        if value != row["name"]:
            if library.outfit_mesh(mod, row) is None:
                raise Problem("Only costume variants can be changed.")
            if value is not None:
                value = value.strip()
                if not value or len(value) > 72 or not value.isprintable():
                    raise Problem("Give the variant a name of up to 72 characters.")
            edits[i] = value
        if value is not None:
            names.append(value.strip().casefold())
            if library.outfit_mesh(mod, row) is not None:
                active.append(dict(row, name=value))
    if not edits or not active:
        raise Problem("Keep at least one costume variant.")
    if any(v and names.count(v.casefold()) > 1 for v in edits.values()):
        raise Problem("That variant name is already in this menu.")
    for i, value in reversed(edits.items()):
        data = _change(data, i, value or "")
    focus = next((r for r in active if r["name"] in edits.values()), active[0])
    return mod.chunks[pid], data, "%016x" % library.outfit_mesh(mod, focus)


def _pak(path, assets):
    mount, seed, entries = pakfile.read_entries(path.read_bytes(), iostore.oodle_decompress)
    matches = [i for i, (key, _) in enumerate(entries) if key.lower() == "assetregistry.bin"]
    if len(matches) != 1:
        raise Problem("The plugin has no separate asset registry.")
    i = matches[0]
    key, data = entries[i]
    entries[i] = key, assetreg.build(assets, existing=data)
    return pakfile.build_plugin(mount, entries, compressor=iostore.oodle_compress, seed=seed)


def write(toc, edited, variant, folder, base, staged, job, coverage, generated=None, transfer=None):
    """Keep original packages. Fork just the mesh and dependency chains
    leading to editable masks, so the original outfit stays independent."""
    standalone = transfer and not variant
    if standalone:
        source = int(transfer[1]["pid"], 16)
    else:
        source = int(variant["pid"], 16) if variant else next(iter(generated))[0]
    label = str(variant["name"]).strip() if variant else None
    job.step("Reading the costume" if standalone else "Reading the Dresscode menu")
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
    if standalone:
        from gui import transplant
        if plugin != "Game":
            raise Problem("Convert this pak to Dresscode before transplanting.")
        donor, args = transfer
        root = f"/Game/OutfitEdits/{source:016x}/{len(packages)}/"
        with ExitStack() as stack:
            transplant.attach(merged[source], donor, args, root, merged, [], stack)
            _container(toc, merged, plugin, "../../../End/Content/", base, staged, job)
        return
    if not variant:
        for i, data in edited.items():
            pkg = merged[toc.package_id(i)]
            if toc.chunk_ids[i][11] == 2:
                pkg["data"] = data
            else:
                pkg["bulks"] = [(b[0], data) if len(b) == 3 and b[2] == i else b
                                for b in pkg["bulks"]]
        return _finish(toc, packages, merged, plugin, folder, base, staged, job, [], generated, {})
    if len(menus) != 1:
        raise Problem("Choose a Dresscode mod with a single costume list.")
    menu = merged[menus[0]]
    rows = moddata.read_outfits(menu["data"])
    mod = preview.open_mod(str(Path(folder, base + ".utoc")))
    row = next((i for i, r in enumerate(rows) if variant.get("row", i) == i
                and library.outfit_mesh(mod, r) == source), None)
    if row is None:
        raise Problem("Choose a model listed as a Dresscode outfit.")

    parents = defaultdict(set)
    entry = rows[row]["actor"] or rows[row]["skeletal_mesh"]
    reachable, pending = set(), [cityhash.package_id(library.package_of(entry))]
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
    private = {toc.package_id(i) for i in edited} | {source} | coverage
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
            if e["cls"] == library.BLUEPRINT:
                leaf = name.rsplit("/", 1)[1]
                assets.append(dict(object_path=name+"."+leaf, package_name=name,
                                   package_path=name.rsplit("/", 1)[0], asset_name=leaf,
                                   class_name="Blueprint", original=old["name"]))
            if e["cls"] in classes:
                assets.append(dict(object_path=name+"."+e["name"], package_name=name,
                                   package_path=name.rsplit("/", 1)[0], asset_name=e["name"],
                                   class_name=classes[e["cls"]], tags=[]))
    path = rename.map_path(entry, moves)
    if not any(a["object_path"].lower() == path.lower() for a in assets):
        raise Problem("The outfit does not point to a standalone mesh.")
    if variant.get("replace"):
        if rows[row]["name"] != variant["name"]:
            raise Problem("Reopen the variant before saving changes.")
        menu["data"] = _change(menu["data"], row, variant["name"], path, replace=True)
    else:
        menu["data"] = _append(menu["data"], row, label, path)
    with ExitStack() as stack:
        if transfer:
            from gui import transplant
            job.step("Fitting the transplanted part")
            donor, args = transfer
            transplant.attach(merged[ids[source]], donor, args, root, merged, assets, stack)
        _finish(toc, packages, merged, plugin, folder, base, staged, job, assets, generated, ids)
    return "%016x" % ids[source]


def _finish(toc, packages, merged, plugin, folder, base, staged, job, assets, generated, ids):
    from gui import coverage
    for (owner, mat), edit in (generated or {}).items():
        if ids and owner not in ids:
            raise Problem("Choose just one outfit for the new variant.")
        coverage.attach(merged, packages, ids.get(owner, owner), mat, edit, assets)
    pak = _pak(Path(folder, base + ".pak"), assets)
    _container(toc, merged, plugin, toc.mount, base, staged, job)
    Path(staged, base + ".pak").write_bytes(pak)


def _container(toc, merged, plugin, mount, base, staged, job):
    hdr, order = mkdc._container_header(toc.container_id, merged)
    build = SimpleNamespace(plugin=plugin, merged=merged, tick=job.step, template_toc=toc)
    directory, stem, _, _ = mkdc._write_container(
        build, toc.container_id, mount, hdr, order, staged)
    target = Path(staged, base + ".utoc")
    for ext in (".utoc", ".ucas"):
        Path(directory, stem + ext).replace(target.with_suffix(ext))
    errors = rename.verify(str(target))
    if errors:
        raise Problem("The edited mod failed verification. " + errors[0])
