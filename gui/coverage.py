"""Give an outfit a private instance of a matching game coverage material."""
import struct

import cityhash
import pkgedit
import rename
import tagged
import zen
from formats import mkpkg
from gui import opacity, preview
from gui.server import Problem

GRID = 256  # 1024 pixels, in BC1 blocks
SURFACE = "/Game/Renderer/MaterialInstance/Surface/"
PARENTS = {"RMI_Surface_Standard_Wide": "RMI_Surface_Standard_Coverage_Wide",
           "RMI_Surface_Fabric_Wide_Detail": "RMI_Surface_Fabric_Coverage_Wide_Detail"}


def compatible(data):
    z = zen.ZenPackage(data)
    span = z.find_export_payload(preview.MATERIAL_INSTANCE)
    if not span or len(z.exports) != 1 or z.uses_unversioned_properties():
        return None
    props = tagged.read_properties(tagged.Reader(data, span[0], z), span[1])
    ref = props.get("Parent")
    params = props.get("TextureParameterValues")
    if not params or not ref or not -len(z.imports) <= ref < 0:
        return None
    if any(p["ParameterInfo"]["Name"].lower() == "coverage" for p in params):
        return None
    for old, new in PARENTS.items():
        if (z.imports[-ref-1] == cityhash.object_id(SURFACE + old, old)
                and preview.game().has(cityhash.package_id(SURFACE + new))):
            return old, new


def material(data, texture, leaf):
    """Preserve the artist's parameters. Append a global texture override
    and wire both its object import and its package loading dependency."""
    old, new = compatible(data)
    z = zen.ZenPackage(data)
    old_id, new_id = (cityhash.package_id(SURFACE + n) for n in (old, new))
    texture_id = cityhash.package_id(texture)
    obj = cityhash.object_id(texture, leaf)
    names = [{old: new, SURFACE + old: SURFACE + new}.get(n, n) for n in z.names]
    props = [("ParameterInfo", ("struct", "MaterialParameterInfo", bytes(16), [
                 ("Name", ("name", "Coverage")),
                 ("Association", ("byte_enum", "EMaterialParameterAssociation", "GlobalParameter")),
                 ("Index", ("int", -1))])),
             ("ParameterValue", ("obj", -len(z.imports) - 1))]
    needed = {texture, leaf}
    tagged.collect_names(props, needed)
    for n in sorted(needed):
        if n not in names:
            names.append(n)
    data = pkgedit.rewrite(data, names=names,
        import_map={cityhash.object_id(SURFACE + old, old): cityhash.object_id(SURFACE + new, new)},
        pkgid_map={old_id: new_id}, extra_imports=[obj], extra_graph=[(texture_id, [(0, 0)])])
    z = zen.ZenPackage(data)
    begin, end = z.find_export_payload(preview.MATERIAL_INSTANCE)
    r = tagged.Reader(data, begin, z)
    ref = -len(z.imports)
    item = tagged.emit_properties(props, names.index) + struct.pack("<Q", names.index("None"))
    out = bytearray(data)
    inserts = []
    for start, name, typ, inner, stop in tagged.fields(r, end):
        if name == "TextureParameterValues" and inner == "StructProperty":
            extra = item
            # Size in the inner struct tag excludes the count and tag.
            if struct.unpack_from("<I", data, r.o + 20)[0] != stop - r.o - 53:
                raise Problem("Unrecognized texture parameter layout.")
            struct.pack_into("<I", out, r.o + 20, stop - r.o - 53 + len(item))
        elif name == "CachedReferencedTextures" and inner == "ObjectProperty":
            extra = struct.pack("<i", ref)
        else:
            continue
        struct.pack_into("<I", out, start + 16, stop - r.o + len(extra))
        struct.pack_into("<I", out, r.o, struct.unpack_from("<I", data, r.o)[0] + 1)
        inserts.append((stop, extra))
    for stop, extra in reversed(inserts):
        out[stop:stop] = extra
    struct.pack_into("<Q", out, z.exp_off + 8, end - begin + len(out) - len(data))
    if opacity._coverage(bytes(out)) != obj:
        raise Problem("The new material did not retain its opacity texture.")
    return bytes(out), old_id, new_id


def attach(merged, packages, source, mat, edit, assets):
    """Only the selected mesh points at the new pair, even when several
    costumes originally shared the same material."""
    mesh, original = merged[source], merged[mat]
    plugin = mesh["name"].split("/")[1]
    root = f"/{plugin}/OutfitEdits/M{source:016x}_{mat:016x}/"
    name = root + original["name"].split("/")[-1]
    leaf = "MP_Coverage"
    texture = root + leaf
    mid, tid = map(cityhash.package_id, (name, texture))
    if mid in merged or tid in merged or mat not in mesh["deps"] or original["bulks"]:
        raise Problem("Could not isolate this material from the other outfits.")
    percent, area = edit
    pixels = bytearray(opacity.block_for(percent) * (GRID * GRID))
    if area:
        opacity.paint_regions(pixels, 0, GRID, GRID, percent, area)
    mask = mkpkg.build_texture(texture, leaf, GRID*4, GRID*4, bytes(pixels), "PF_DXT1",
                               lighting_guid=struct.pack("<QQ", mid, tid), linear=True)
    mask = opacity.remember(mask, percent, area)
    moves = {original["name"].lower(): name}
    maps = rename.build_maps({mat: packages[mat]}, moves)
    data = rename.rewrite_package(original["data"], original["name"], moves, maps)
    data, old, new = material(data, texture, leaf)
    if old not in original["deps"]:
        raise Problem("The surface dependency is missing from this material.")
    deps = [new if d == old else d for d in original["deps"]] + [tid]
    merged[mid] = dict(original, data=data, name=name, deps=deps)
    merged[tid] = dict(data=mask, name=texture, deps=[], exp=1, bun=1, bulks=[])
    mesh["data"] = rename.rewrite_package(mesh["data"], mesh["name"], moves, maps)
    mesh["deps"] = [mid if d == mat else d for d in mesh["deps"]]
    for path, kind in ((name, "MaterialInstanceConstant"), (texture, "Texture2D")):
        obj = zen.ZenPackage(merged[cityhash.package_id(path)]["data"]).exports[0]["name"]
        assets.append(dict(object_path=path+"."+obj, package_name=path,
                           package_path=path.rsplit("/", 1)[0], asset_name=obj,
                           class_name=kind, tags=[]))
