"""Edit native coverage masks or create private ones for compatible outfits."""
from collections import defaultdict
import struct

import numpy as np

import cityhash
import pkgedit
import tagged
import zen
from meshedit import meshparts, skm
from gui import preview
from gui.server import Problem


def level(block):
    """Decode a solid BC1 block. Selectors must agree on all 16 pixels."""
    a, b, bits = struct.unpack("<HHI", block)
    selector = bits & 3
    if bits != selector * 0x55555555:
        return None
    if selector == 3 and a <= b:
        return None
    weight = (1, 0, 2/3 if a > b else 0.5, 1/3)[selector]
    rgb = [((a >> shift & mask) * weight + (b >> shift & mask) * (1-weight)) / mask
           for shift, mask in ((11, 31), (5, 63), (0, 31))]
    if max(rgb) - min(rgb) > 0.025:
        return None
    return round(sum(rgb) * 100 / 3) or None


def block_for(percent):
    """Use BC1's interpolated colors for finer levels than RGB565 alone."""
    # Match the RGB565 endpoint pairs used by Loveless at its preset
    # levels, including its choice between equivalent interpolations.
    presets = {25: (0x4208, 0x39e7, 2), 33: (0x59eb, 0x530a, 3),
               50: (0x83d0, 0x7c0f, 3), 66: (0xad35, 0xa554, 3),
               75: (0xc618, 0xbdf7, 3)}
    if percent in presets:
        a, b, selector = presets[percent]
        return struct.pack("<HHI", a, b, selector * 0x55555555)

    def endpoint(r, g):
        return r << 11 | g << 5 | r
    value = min(percent, 100 - percent)
    r, g = round(value * 93 / 100), round(value * 189 / 100)
    a = endpoint(r // 3 + r % 3, g // 3 + g % 3)
    b = endpoint(r // 3, g // 3)
    if percent > 50:
        a, b = 65535 - b, 65535 - a
    if a == b:
        return struct.pack("<HHI", a, b, 0xaaaaaaaa)
    return struct.pack("<HHI", a, b, 0xaaaaaaaa if percent > 50 else 0xffffffff)


def _coverage(data):
    pkg = zen.ZenPackage(data)
    span = pkg.find_export_payload(preview.MATERIAL_INSTANCE)
    if not span:
        return None
    props = tagged.read_properties(tagged.Reader(data, span[0], pkg), span[1])

    def imported(ref):
        if isinstance(ref, int) and -len(pkg.imports) <= ref < 0:
            return pkg.imports[-ref - 1]

    parent = imported(props.get("Parent"))
    if not any(n.startswith("/Game/Renderer/MaterialInstance/Surface/RMI_Surface_")
               and "_Coverage" in n and cityhash.object_id(n, n.split("/")[-1]) == parent
               for n in pkg.names):
        return None
    params = props.get("TextureParameterValues") or []
    masks = [imported(v["ParameterValue"]) for v in params
             if v["ParameterInfo"]["Name"].lower() == "coverage"]
    if len(masks) == 1 and sum(imported(v["ParameterValue"]) == masks[0] for v in params) == 1:
        return masks[0]


# Keep the exact slider values in otherwise unused texture name entries.
# A piece's first triangle survives hiding other pieces, unlike its UI number.
_TAG = "MPFadeV1_"


def settings(data):
    values = {}
    for name in zen.ZenPackage(data).names:
        if name.startswith(_TAG):
            try:
                first, value = map(int, name[len(_TAG):].split("_"))
            except ValueError:
                return None
            if not 1 <= value <= 100 or first in values or len(values) > 2048:
                return None
            values[first] = value
    if -1 in values:
        return values.pop(-1), values


def remember(data, percent, area):
    names = zen.ZenPackage(data).names
    keep = [n for n in names if not n.startswith(_TAG)]
    if names[:len(keep)] != keep:
        raise Problem("The saved opacity settings have changed.")
    if area:
        keep.append(f"{_TAG}-1_{percent}")
        for first, (value, _) in area.items():
            keep.append(f"{_TAG}{first}_{value}")
    return pkgedit.rewrite(data, names=keep, allow_shrink=True) if keep != names else data


def restore(data, mesh, section, values):
    found = meshparts.pieces(data, mesh, section)
    for group in found["groups"]:
        group["separate"] = True
        group["opacity"] = values.get(group["runs"][0], 100)
    return found


class Index:
    """Collect references during the editor's existing package scan."""
    def __init__(self, toc):
        self.toc = toc
        self.incomplete = False
        self.users = defaultdict(set)
        self.exports = {}
        self.bulk = {(toc.package_id(i), cid[11]): i for i, cid in enumerate(toc.chunk_ids)
                     if cid[11] in (preview.BULK, preview.OPTIONAL)}
        self.materials = {}
        self.masks = {}
        self.saved = {}
        self.candidates = {}
        self.create = {}

    def record(self, i, pkg):
        for obj in pkg.imports:
            self.users[obj].add(i)
        for e in pkg.exports:
            if e["cls"] in (preview.MATERIAL_INSTANCE, preview.TEXTURE2D):
                self.exports[e["gimp"]] = i

    def material(self, i):
        if i not in self.materials:
            self.materials[i] = _coverage(self.toc.read(i, self.toc.block_size))
        return self.materials[i]

    def read(self, mask):
        """Validate streamed and inline mip spans before allowing a write."""
        toc = self.toc
        i = self.exports[mask]
        data = toc.read(i)
        tex = preview.read_texture(data)
        if not tex or tex["format"] != "PF_DXT1" or not tex["mips"]:
            return None
        saved = settings(data)
        chunks, spans, first = {i: data}, [], None
        for w, h, flags, size, offset in tex["mips"]:
            if min(w, h) < 1 or size != ((w+3)//4) * ((h+3)//4) * 8 or offset < 0:
                return None
            chunk = i
            if not flags & preview._INLINE:
                kind = preview.OPTIONAL if flags & preview._OPTIONAL_BULK else preview.BULK
                chunk = self.bulk[toc.package_id(i), kind]
                if chunk not in chunks:
                    chunks[chunk] = toc.read(chunk)
            raw = chunks[chunk][offset:offset+size]
            first = first or raw[:8]
            if len(raw) != size or (not saved and raw != first * (size // 8)):
                return None
            spans.append((chunk, offset, size, (w+3)//4, (h+3)//4))
        if saved:
            self.saved[mask] = saved[1]
        value = saved[0] if saved else level(first)
        if value:
            return value, spans, chunks

    def identify(self, meshes, generate=False):
        if self.incomplete:
            return
        for mesh in meshes:
            for part in mesh["parts"]:
                mat = self.exports.get(part["material_id"])
                if mat is None:
                    continue
                try:
                    mask = self.material(mat)
                    if mask is None and generate:
                        from gui import coverage
                        if mat not in self.candidates:
                            self.candidates[mat] = coverage.compatible(self.toc.read(mat))
                        if self.candidates[mat]:
                            source = self.toc.package_id(mesh["chunk"])
                            key = f"new-{source:016x}-{part['material_id']:016x}"
                            self.create[key] = source, self.toc.package_id(mat)
                            part.update(mask=key, grid=(coverage.GRID, coverage.GRID))
                    if mask not in self.exports:
                        continue
                    if mask not in self.masks:
                        self.masks[mask] = None
                        if all(self.material(i) == mask for i in self.users[mask]):
                            result = self.read(mask)
                            if result:
                                self.masks[mask] = (result[0], result[1][0][3:])
                    if self.masks[mask]:
                        value, size = self.masks[mask]
                        part.update(mask="%016x" % mask, opacity=value, grid=size, saved=self.saved.get(mask))
                except (ValueError, IndexError, KeyError, TypeError, struct.error,
                        AttributeError, OSError, RuntimeError, OverflowError):
                    continue  # Unsupported material. Whole-part visibility still works.

    def write(self, changes, new):
        for key, (percent, area) in changes.items():
            mask = int(key, 16)
            _, spans, chunks = self.read(mask)
            block = block_for(percent)
            for chunk, offset, size, width, height in spans:
                if chunk not in new:
                    new[chunk] = bytearray(chunks[chunk])
                raw = new[chunk]
                raw[offset:offset+size] = block * (size // 8)
                if area:
                    paint_regions(raw, offset, width, height, percent, area)
            for chunk in chunks:
                new[chunk] = bytes(new[chunk])
            i = self.exports[mask]
            new[i] = remember(new[i], percent, area)


def regions(payload, mesh, section, found):
    """UV triangles in section order, before any pieces are removed."""
    if not 1 < len(found["groups"]) <= 2048:
        return None
    after, _ = skm.parse_head(payload, 0, len(payload), skm.NoNames(), verbose=False)
    head = skm.parse_lod_header(payload, after)
    _, end = preview._sections(payload, head)
    geo = preview._inline(payload, end)
    uv = geo["uv"].reshape(-1, geo["sets"], 2)[:, 0]
    part = mesh["parts"][section]
    start = part["start"]
    coords = uv[geo["index"][start:start+3*part["triangles"]]]
    if not np.isfinite(coords).all() or coords.min() < 0 or coords.max() > 1:
        return None
    return coords.reshape(-1, 3, 2).astype(float)


def paint_regions(raw, offset, width, height, percent, area):
    """Rasterize the actual triangles into BC1 blocks. A one-block gutter
    limits filtering seams. Paint interiors last, ahead of all gutters."""
    blocks = np.frombuffer(raw, dtype="V8", count=width*height, offset=offset).reshape(height, width)
    interior = np.zeros_like(blocks)
    for value, triangles in area.values():
        color = block_for(max(1, round(value*percent/100)))
        tri = triangles * (width, height)
        lo = np.floor(tri.min(axis=1)).astype(int)
        hi = np.floor(tri.max(axis=1)).astype(int)
        for y in range(max(0, lo[:, 1].min()), min(height, hi[:, 1].max()+1)):
            # Clip the three edges to this horizontal strip. Endpoints
            # inside the strip contribute to both extrema.
            a = tri[(lo[:, 1] <= y) & (hi[:, 1] >= y)]
            if not len(a):
                continue
            b = np.roll(a, -1, axis=1)
            dy = b[:,:,1] - a[:,:,1]
            hits = (np.minimum(a[:,:,1], b[:,:,1]) <= y+1) & (np.maximum(a[:,:,1], b[:,:,1]) >= y)
            t = (np.array([y, y+1]) - a[:,:,1,None]) / np.where(dy == 0, 1, dy)[:,:,None]
            x = a[:,:,0,None] + t.clip(0, 1) * (b - a)[:,:,0,None]
            low = np.where(hits[:,:,None], x, np.inf).min(axis=(1,2))
            high = np.where(hits[:,:,None], x, -np.inf).max(axis=(1,2))
            for left, right in zip(low.astype(int), high.astype(int)):
                blocks[max(0,y-1):y+2, max(0,left-1):right+2] = color
                interior[y, left:right+1] = color
    painted = interior.view("<u8") != 0
    blocks[painted] = interior[painted]


def plan(index, meshes, requested, generate=False):
    """Re-resolve all references from the staged copy, never client offsets."""
    index.identify(meshes, generate)
    changes = {}
    for key, edit in requested.items():
        targets = [(m, i) for m in meshes for i, p in enumerate(m["parts"])
                   if p.get("mask") == key]
        percent = int(edit["percent"])
        if not targets or not 1 <= percent <= 100:
            raise Problem("The opacity mask changed. Reopen Edit parts.")
        area = None
        if edit.get("pieces"):
            m, i = targets[0]
            if len(targets) != 1 or not m["buffers"]:
                raise Problem("Shared masks only support whole-part opacity.")
            data = index.toc.read(m["chunk"])
            payload, _ = preview._payload(data)
            found = meshparts.pieces(data, m, i)
            values = {int(k): int(v) for k, v in edit["pieces"].items()}
            bounds = regions(payload, m, i, found)
            if bounds is None or edit["stamp"] != found["stamp"]:
                raise Problem("The piece layout changed. Reopen Edit parts.")
            area = {}
            for k, value in sorted(values.items()):
                if not 0 <= k < len(found["groups"]) or not 1 <= value <= 100:
                    raise Problem("The piece selection changed. Reopen Edit parts.")
                runs = found["groups"][k]["runs"]
                triangles = np.concatenate([bounds[a:b] for a, b in zip(runs[::2], runs[1::2])])
                area[runs[0]] = value, triangles
        changes[key] = percent, area
    return changes
