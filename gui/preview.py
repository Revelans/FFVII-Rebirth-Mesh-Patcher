"""
preview.py -- a mod's model and textures, ready for a graphics card.

The window shows the actual costume, not a stand-in, so this reads the same
model the game would: geometry out of the skeletal mesh, materials out of the
packages its slots point at, textures in the compressed form they are stored
in. Nothing is decoded on the way -- a graphics card reads BC7 and friends
directly, which is what makes a 300MB costume appear in well under a second.

WHERE THINGS COME FROM
----------------------
A costume rarely ships everything it wears. Skin, eyes and hair usually point
at the game's own materials, so whatever a mod does not have is looked up in
the installed game. Without the game those parts are simply plain.

The two kinds of material describe themselves differently:

  a mod's     spells everything out, so it is read;
  the game's  uses a compact format that needs a schema to read, but the
              names it has for its textures ("Color", "Roughness") sit right
              next to them and are easy to spot.

WHAT IS SENT
------------
One block per model and one per texture: a short JSON description followed by
the raw buffers it describes. See pack().
"""

import collections
import json
import os
import re
import struct
import threading

import numpy as np

import cityhash
import conheader
import iostore
import pkgedit
import stockgraft
import tagged
import zen

from meshedit import meshfix
from meshedit import meshparts
from meshedit import shader_decode
from meshedit import skm

from gui import playback, pose

TEXTURE2D = cityhash.object_id("/Script/Engine", "Texture2D", 1)
MATERIAL_INSTANCE = cityhash.object_id("/Script/Engine",
                                       "MaterialInstanceConstant", 1)

PACKAGE, BULK, OPTIONAL = 2, 3, 4


def pack(info, buffers):
    """One reply: length, JSON, then the buffers it lists, each on a 16-byte
    line. The JSON gains `at`, {name: [offset, length]}, counted from the end
    of the JSON -- so writing the offsets cannot move them."""
    at, blobs, o = {}, [], 0
    for name, v in buffers.items():
        b = v if isinstance(v, bytes) else np.ascontiguousarray(v).tobytes()
        at[name] = [o, len(b)]
        b += bytes(-len(b) % 16)
        blobs.append(b)
        o += len(b)
    head = json.dumps(dict(info, at=at)).encode()
    head += b" " * (-(4 + len(head)) % 16)
    return b"".join([struct.pack("<I", len(head)), head] + blobs)


# ---------------------------------------------------------------------------
# Containers
# ---------------------------------------------------------------------------

# One lock per mod on disk. A mod being fixed is rewritten in place, and
# Windows refuses to replace a file somebody is reading, so the previews and
# the jobs take turns -- per mod, so fixing one never freezes the picture of
# another.
_locks = collections.defaultdict(threading.RLock)
_locks_guard = threading.Lock()


def lock_for(utoc):
    with _locks_guard:
        return _locks[os.path.normcase(os.path.abspath(utoc))]


class Mod:
    """A mod's container: what is in it, by package.

    The file handle is opened for each read and closed again, so nothing here
    ever stops the mod being fixed, moved or deleted.
    """

    def __init__(self, utoc):
        self.path = os.path.abspath(utoc)
        self.lock = lock_for(utoc)
        with self.lock:
            self.toc = iostore.Toc(self.path)
            self.toc.close()
            self.chunks, self.bulks = {}, {}
            for i, cid in enumerate(self.toc.chunk_ids):
                pid = struct.unpack_from("<Q", cid)[0]
                if cid[11] == PACKAGE:
                    self.chunks[pid] = i
                elif cid[11] in (BULK, OPTIONAL):
                    self.bulks[pid, cid[11]] = i
            self.objects, self.names, self.classes = {}, {}, {}
            with self.reading():
                for pid, i in self.chunks.items():
                    self._look(pid, i)

    def reading(self):
        return _Reading(self)

    def _look(self, pid, i):
        """Index one package from its first block, which holds its header."""
        try:
            pkg = zen.ZenPackage(self.head(i))
        except Exception:
            try:
                pkg = zen.ZenPackage(self.toc.read(i))
            except Exception:
                return
        self.names[pid] = pkgedit.package_name_of(pkg)
        self.classes[pid] = {e["cls"] for e in pkg.exports}
        for e in pkg.exports:
            if e["gimp"] != cityhash.NULL_INDEX:
                self.objects[e["gimp"]] = pid

    def head(self, i):
        toc = self.toc
        offset, length = toc.offlen[i]
        if length <= toc.block_size:
            return toc.read(i)
        saved = toc.offlen[i]
        toc.offlen[i] = (offset, toc.block_size)
        try:
            return toc.read(i)
        finally:
            toc.offlen[i] = saved

    def package(self, pid):
        i = self.chunks.get(pid)
        if i is None:
            return None
        with self.reading():
            return self.toc.read(i)

    def bulk(self, pid, kind=BULK):
        i = self.bulks.get((pid, kind))
        if i is None:
            return None
        with self.reading():
            return self.toc.read(i)

    def leaf(self, pid):
        return self.names.get(pid, "").rsplit("/", 1)[-1]

    def object_of(self, pid):
        """The id other packages import this package's main object by."""
        name = self.names.get(pid)
        if not name:
            return None
        return cityhash.object_id(name, name.rsplit("/", 1)[-1])

    def deps(self, pid):
        """What a package imports, from the container's own header."""
        try:
            with self.reading():
                raw, info = _header_of(self.toc)
            ids = conheader.package_ids(raw, info)
            return conheader.imported_packages(raw, info, ids.index(pid))
        except Exception:
            return []


class _Reading:
    """`with mod.reading():` -- the .ucas is open, and only here."""

    def __init__(self, mod):
        self.mod = mod

    def __enter__(self):
        m = self.mod
        m.lock.acquire()
        self.outer = not m.toc.ucas.closed
        if not self.outer:
            try:
                m.toc.ucas = open(os.path.splitext(m.path)[0] + ".ucas", "rb")
            except OSError:
                m.lock.release()
                raise

    def __exit__(self, *_):
        if not self.outer:
            self.mod.toc.ucas.close()
        self.mod.lock.release()


def _header_of(toc):
    i = next(i for i in range(toc.n) if toc.chunk_type(i) == 10)
    raw = toc.read(i)
    return raw, conheader.parse(raw)


_open = collections.OrderedDict()       # (path, time, size) -> Mod
_open_guard = threading.Lock()


def open_mod(utoc):
    """The container, from memory when the file has not changed since."""
    st = os.stat(utoc)
    key = (os.path.normcase(os.path.abspath(utoc)), st.st_mtime_ns, st.st_size)
    with _open_guard:
        got = _open.get(key)
        if got:
            _open.move_to_end(key)
            return got
    got = Mod(utoc)
    with _open_guard:
        for k in [k for k in _open if k[0] == key[0]]:
            del _open[k]
        _open[key] = got
        while len(_open) > 12:
            _open.popitem(last=False)
    return got


class Game:
    """The installed game's own packages, for whatever a mod borrows."""

    def __init__(self):
        self.lock = threading.RLock()
        files, pids, kinds, chunks, owner = stockgraft._utocs(), [], [], [], []
        for n, u in enumerate(files):
            count, blob = stockgraft._ids(u)
            if not count:
                continue
            row = np.frombuffer(blob, dtype=[("pid", "<u8"), ("x", "V3"),
                                             ("kind", "u1")])
            pids.append(row["pid"])
            kinds.append(row["kind"])
            chunks.append(np.arange(count))
            owner.append(np.full(count, n))
        self.files = files
        if pids:
            pid = np.concatenate(pids)
            order = np.argsort(pid, kind="stable")
            self.pid = pid[order]
            self.kind = np.concatenate(kinds)[order]
            self.chunk = np.concatenate(chunks)[order]
            self.owner = np.concatenate(owner)[order]
        else:
            self.pid = np.zeros(0, dtype=np.uint64)
        self._names = {}

    def __bool__(self):
        return len(self.pid) > 0

    def _rows(self, pid, kind):
        a = np.searchsorted(self.pid, np.uint64(pid), "left")
        b = np.searchsorted(self.pid, np.uint64(pid), "right")
        return [(self.files[self.owner[k]], int(self.chunk[k]))
                for k in range(a, b) if self.kind[k] == kind]

    def has(self, pid):
        return bool(self._rows(pid, PACKAGE))

    def _read(self, pid, kind, most=None):
        rows = self._rows(pid, kind)
        if not rows:
            return None
        with self.lock:
            return stockgraft._toc(rows[0][0]).read(rows[0][1], most)

    def package(self, pid):
        return self._read(pid, PACKAGE)

    def bulk(self, pid, kind=BULK):
        return self._read(pid, kind)

    def name(self, pid):
        """/Game/.../Name, or None if it is not the game's."""
        if pid not in self._names:
            for most in (1 << 16, None):        # the header is all it takes
                data = self._read(pid, PACKAGE, most)
                if data is None:
                    return None
                try:
                    self._names[pid] = pkgedit.package_name_of(
                        zen.ZenPackage(data))
                    break
                except Exception:
                    if most is None:
                        raise
        return self._names[pid]

    def leaf(self, pid):
        """A package's file name without its ending; None if not the game's."""
        name = self.name(pid)
        return name and name.rsplit("/", 1)[-1]

    def object_of(self, pid):
        """The id other packages import this package's main object by."""
        name = self.name(pid)
        return name and cityhash.object_id(name, name.rsplit("/", 1)[-1])

    def deps(self, pid):
        rows = self._rows(pid, PACKAGE)
        if not rows:
            return []
        with self.lock:
            entry = stockgraft._entry(pid, dict(pkg=rows[0]))
        return list(entry[2]) if entry else []


_game = None
_game_guard = threading.Lock()


def game():
    global _game
    with _game_guard:
        if _game is None:
            _game = Game()
        return _game


def forget_game():
    """After the game folder changes in the settings."""
    global _game
    with _game_guard:
        _game = None
        for cache in (stockgraft._blobs, stockgraft._tocs, stockgraft._headers):
            cache.clear()


# Package id -> the installed mod holding it. Costumes often share a body or a
# set of textures that ships as a mod of its own, and in the game all of them
# are loaded together; see World.
_shelf = {}


def stock_the_shelf(utocs):
    """Note which installed mod holds which package. Reads id lists only."""
    found = {}
    for u in utocs:
        count, blob = stockgraft._ids(u)
        stockgraft._blobs.pop(u, None)
        for k in range(count):
            if blob[k * 12 + 11] == PACKAGE:
                found.setdefault(struct.unpack_from("<Q", blob, k * 12)[0], u)
    _shelf.clear()
    _shelf.update(found)


class World:
    """Everything a mod can see: its own files, then the game's, then the other
    installed mods'. With no mod, one of the game's own models is on show."""

    def __init__(self, mod=None):
        self.mod = mod

    def home(self, pid):
        """Where a package lives -- a Mod, the Game, or None."""
        if self.mod is not None and pid in self.mod.chunks:
            return self.mod
        if game().has(pid):
            return game()
        if self.mod is not None and pid in _shelf:
            try:
                return open_mod(_shelf[pid])
            except Exception:
                pass
        return None

    def behind(self, imp, deps):
        """(home, package id) of an imported object, or None."""
        if self.mod is not None and imp in self.mod.objects:
            return self.mod, self.mod.objects[imp]
        for pid in deps:
            src = self.home(pid)
            if src is not None and src.object_of(pid) == imp:
                return src, pid
        return None


# ---------------------------------------------------------------------------
# Textures
# ---------------------------------------------------------------------------

# format -> (what the page calls it, bytes per 4x4 block or per texel, blocks?)
FORMATS = {
    "PF_DXT1": ("bc1", 8, True),
    "PF_DXT3": ("bc2", 16, True),
    "PF_DXT5": ("bc3", 16, True),
    "PF_BC4": ("bc4", 8, True),
    "PF_BC5": ("bc5", 16, True),
    "PF_BC6H": ("bc6h", 16, True),
    "PF_BC7": ("bc7", 16, True),
    "PF_B8G8R8A8": ("rgba8", 4, False),
    "PF_R8G8B8A8": ("rgba8", 4, False),
    "PF_G8": ("r8", 1, False),
    "PF_FloatRGBA": ("rgba16f", 8, False),
}

_INLINE, _OPTIONAL_BULK = 0x40, 0x800


def read_texture(data):
    """
    {width, height, format, mips: [(w, h, flags, size, offset)]} of a texture
    package, or None. Works on a mod's and on the game's: the platform data is
    found by the name of its pixel format, which both store as plain text.
    """
    pkg = zen.ZenPackage(data)
    span = pkg.find_export_payload(TEXTURE2D)
    if span is None:
        return None
    p = data.find(b"PF_", span[0])
    if p < 0:
        return None
    n = struct.unpack_from("<i", data, p - 4)[0]
    width, height = struct.unpack_from("<ii", data, p - 16)
    fmt = data[p:p + n - 1].decode("ascii", "replace")
    if not (0 < width <= 16384 and 0 < height <= 16384 and 3 < n < 40):
        return None
    o = p + n
    _first, count = struct.unpack_from("<ii", data, o)
    o += 8
    mips = []
    for _ in range(min(count, 16)):
        o += 4
        flags, _elements, size = struct.unpack_from("<Iii", data, o)
        offset = struct.unpack_from("<q", data, o + 12)[0]
        o += 20
        if flags & _INLINE:
            offset = o
            o += size
        w, h, _d = struct.unpack_from("<iii", data, o)
        o += 12
        mips.append((w, h, flags, size, offset))
    return dict(width=width, height=height, format=fmt, mips=mips)


def texture(world, pid, largest=2048):
    """A texture as one reply: its mips from `largest` down, in the form the
    graphics card wants. None when it cannot be shown."""
    src = world.home(pid)
    data = src.package(pid) if src else None
    tex = read_texture(data) if data else None
    if tex is None or tex["format"] not in FORMATS:
        return None
    kind, unit, blocks = FORMATS[tex["format"]]

    mips = tex["mips"]
    keep = [m for m in mips if max(m[0], m[1]) <= largest] or mips[-1:]
    bulk = {}
    out, buffers = [], {}
    for w, h, flags, size, offset in keep:
        if flags & _INLINE:
            raw = data[offset:offset + size]
        else:
            b = OPTIONAL if flags & _OPTIONAL_BULK else BULK
            if b not in bulk:
                bulk[b] = src.bulk(pid, b)
            if bulk[b] is None or offset + size > len(bulk[b]):
                if out:
                    break
                continue
            raw = bulk[b][offset:offset + size]
        if blocks:
            want = ((w + 3) // 4) * ((h + 3) // 4) * unit
        else:
            want = w * h * unit
        if len(raw) < want:
            break
        raw = raw[:want]
        if tex["format"] == "PF_B8G8R8A8":
            raw = np.frombuffer(raw, np.uint8).reshape(-1, 4)[:, [2, 1, 0, 3]]
            raw = raw.tobytes()
        # The smallest steps are stored as whole blocks and say 4x4; the graphics
        # card counts them as what is left after halving.
        k = len(out)
        out.append([max(1, out[0][0] >> k), max(1, out[0][1] >> k)] if out
                   else [w, h])
        buffers[f"mip{len(out) - 1}"] = raw
    if not out:
        return None
    info = dict(format=kind, mips=out)
    if kind == "bc1" and isinstance(src, Mod):
        from gui.opacity import block_for, level
        raw = buffers["mip0"]
        value = level(raw[:8])
        if value:
            blocks = np.frombuffer(raw, "<u8")
            if np.all(blocks == blocks[0]):
                info["coverage"] = value
            elif raw[:8] == block_for(value):
                # A saved piece edit contains several flat coverage levels.
                known = {int.from_bytes(block_for(k), "little") for k in range(1, 101)}
                info["graded"] = all(int(b) in known for b in np.unique(blocks))
    return pack(info, buffers)


# ---------------------------------------------------------------------------
# Materials
# ---------------------------------------------------------------------------

# What a material calls a texture -> the job it does.
ROLES = {
    "color": "color", "basecolor": "color", "base color": "color",
    "diffuse": "color", "albedo": "color",
    "normal": "normal", "roughness": "roughness", "metallic": "metallic",
    "occlusion": "occlusion", "wideocclusion": "wide",
    "widebentnormal": "bent",
    "coverage": "coverage", "opacity": "opacity", "opacitymask": "coverage",
    "emissive": "emissive", "emissivecolor": "emissive",
    "detail": "detail", "detailnormal": "fine", "pores": "pores",
    "iriscolor": "iris",
}

# The same, from the ending of one of the game's texture names. _Mr and _Mg are
# the red and green of one mask -- metal and roughness, in that order; the r is
# not for roughness. (Measured: a face is 0 in one and 170 in the other.)
ENDINGS = [("_c", "color"), ("_n", "normal"), ("_mr", "metallic"),
           ("_mg", "roughness"), ("_o", "wide"), ("_a", "coverage"),
           ("_e", "emissive")]

# How the game's own materials store which texture they call what: a name, "for
# the whole material", no number, and one of the package's imports.
_TOLD = re.compile(rb"(....)\0{4}\x02\xff{4}(....)", re.S)

# What sort of surface a material is, from the game material it is based on.
KINDS = [("eyelash", "standard"), ("eyebrow", "brow"),
         ("eye", "eye"), ("hair", "hair"), ("skin", "skin"),
         ("fabric", "fabric"), ("cloth", "fabric"), ("materia_", "gem"),
         ("glass", "glass"), ("crystal", "glass"), ("translucent", "glass"),
         ("transparent", "glass")]


def _kind_of(name):
    low = name.lower()
    return next((kind for word, kind in KINDS if word in low), "standard")


def _named(leaf):
    low = leaf.lower()
    return next((role for end, role in ENDINGS if low.endswith(end)), None)


def _two_pictures(textures):
    if "iris" in textures and "color" in textures:
        textures["sclera"] = textures.pop("color")


def _told(data):
    pkg = zen.ZenPackage(data)
    span = pkg.find_export_payload(MATERIAL_INSTANCE)
    out = {}
    for m in _TOLD.finditer(data, *span) if span else ():
        name, = struct.unpack("<I", m[1])
        obj, = struct.unpack("<i", m[2])
        if name < len(pkg.names) and -len(pkg.imports) <= obj < 0:
            out[pkg.names[name]] = pkg.imports[-obj - 1]
    return out


def _game_material(world, pid):
    out = dict(name=game().leaf(pid) or "", kind="standard", textures={},
               stock=True)
    textures = out["textures"]
    leaves = {dep: game().leaf(dep) for dep in game().deps(pid)}
    for leaf in leaves.values():
        if leaf and leaf.startswith("RMI_"):
            out["kind"] = _kind_of(leaf)
            if "coverage" in leaf.lower():
                out["masked"] = True
    if _kind_of(out["name"]) == "brow":     # its parent does not say so
        out["kind"] = "brow"
    objects = {game().object_of(dep): dep for dep, leaf in leaves.items()
               if leaf}
    for param, obj in _told(game().package(pid)).items():
        role = ROLES.get(param.lower())
        if role and obj in objects:
            textures[role] = "%016x" % objects[obj]
    if textures:
        _two_pictures(textures)
        return out
    stem = out["name"].lower()
    for dep, leaf in leaves.items():
        role = _named(leaf) if leaf else None
        if role is None or "_detail_" in leaf.lower():
            continue
        if role == "color" and out["kind"] == "eye":
            role = "sclera" if leaf.lower().startswith("common_eye") else "iris"
        own = leaf.lower().rsplit("_", 1)[0] == stem
        if role not in textures or own:
            textures[role] = "%016x" % dep
    return out


def _mod_material(world, src, pid, depth=0):
    """A material some mod ships, with whatever its parent adds."""
    data = src.package(pid)
    name = src.leaf(pid)
    out = dict(name=name, kind="standard", textures={}, stock=False)
    pkg = zen.ZenPackage(data)
    span = pkg.find_export_payload(MATERIAL_INSTANCE)
    if span is None:
        return out
    deps = src.deps(pid)
    props = tagged.read_properties(tagged.Reader(data, span[0], pkg), span[1])

    def imported(index):
        if isinstance(index, int) and -len(pkg.imports) <= index <= -1:
            imp = pkg.imports[-index - 1]
            if imp in src.objects:
                return src, src.objects[imp]
            return world.behind(imp, deps)
        return None

    parent = imported(props.get("Parent"))
    out["coverageSurface"] = any(n.startswith("/Game/Renderer/MaterialInstance/Surface/RMI_Surface_")
                                 and "_Coverage" in n for n in pkg.names)
    if parent and depth < 4:
        if parent[0] is not game():
            base = _mod_material(world, *parent, depth + 1)
            out.update(base, name=name)
        else:
            leaf = game().leaf(parent[1]) or ""
            if leaf.startswith("RMI_"):
                out["kind"] = _kind_of(leaf)
                out["masked"] = ("coverage" in leaf.lower()
                                 or out["kind"] == "hair")
            else:
                out.update(_game_material(world, parent[1]), name=name,
                           stock=False)
    textures = dict(out["textures"])
    given = {str((e.get("ParameterInfo") or {}).get("Name", "")).lower():
             imported(e.get("ParameterValue"))
             for e in props.get("TextureParameterValues") or []}
    for param, found in sorted(given.items(), key=lambda kv: kv[0] in
                               ROLES.values()):
        role = ROLES.get(param)
        if role and found:
            textures[role] = "%016x" % found[1]
    _two_pictures(textures)
    # A cut-out left over from a copied material does nothing in the game
    # unless the surface it is based on has cut-outs.
    if not out.get("masked", True):
        textures.pop("coverage", None)
    out["textures"] = textures
    if out["kind"] == "standard":
        guess = _kind_of(name)
        out["kind"] = guess if guess != "gem" else "standard"
    return out


def material(world, imp, deps):
    """What a slot is made of -- always something, if only a plain surface."""
    try:
        found = world.behind(imp, deps)
        if found and found[0] is game():
            return _game_material(world, found[1])
        if found:
            return _mod_material(world, *found)
    except Exception:
        pass
    return dict(name="", kind="plain", textures={}, stock=False)


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------

def _payload(data):
    pkg = zen.ZenPackage(data)
    span = pkg.find_export_payload(skm.SKELETAL_MESH)
    if span is None:
        return None, pkg
    return data[span[0]:span[1]], pkg


def _bones(payload, after, info):
    """(names, parents, poses) -- the pose rows are quaternion, position,
    scale."""
    at = after - info["n_namemap"] * 12 - 4 - info["n_pose"] * 40
    poses = np.frombuffer(payload, "<f4", info["n_pose"] * 10, at)
    return ([b[0] for b in info["bones"]], [b[1] for b in info["bones"]],
            poses.reshape(-1, 10).astype(np.float64))


def _sections(payload, level):
    """Each section, with its bone map -- the skin weights count bones from the
    section's own short list."""
    dup, end = meshfix.detect_dup_verts(payload, level["sections_at"],
                                        level["n_sections"])
    out, o, first = [], level["sections_at"], 0
    for _ in range(level["n_sections"]):
        sec, layout = meshfix.parse_section_bounds(payload, o, dup)
        # The map follows the fixed fields: 2+2+4+4+4+1+4+4+4+4+4 bytes.
        sec["bones"] = np.frombuffer(payload, "<u2", sec["n_bonemap"], o + 37)
        sec["disabled"] = bool(meshfix.u32(payload, layout["dup_end"]))
        # Sections keep their vertices one after another, in this order.
        sec["first"] = first
        first += sec["n_vertices"]
        out.append(sec)
        o = layout["end"]
    return out, end


def _inline(payload, end):
    """The buffers of a level that keeps them right behind its sections, which
    is how every mod is made."""
    buf = meshfix._walk_vertex_buffers(payload, end)
    if buf is None or buf["elem"] not in (4, 8, 16):
        raise ValueError("this model's geometry is stored in a way this app "
                         "cannot show")
    n = buf["n_verts"]
    out = dict(
        n=n, sets=buf["n_tex"],
        pos=np.frombuffer(payload, "<f4", n * 3, buf["pos_at"]),
        frames=np.frombuffer(payload, np.uint8, buf["elem"] * buf["count"],
                             buf["data"]),
        uv=np.frombuffer(payload, "<f2" if buf["uv_elem"] == 4 else "<f4",
                         buf["uv_count"] * 2, buf["uv_data"]),
        index=np.frombuffer(payload, f"<u{buf['index_size']}", buf["n_index"],
                            buf["index_at"]),
        skin=None)
    o = buf["uv_data"] + buf["uv_elem"] * buf["uv_count"] + 2
    try:
        varying, most, _all, verts, wide, elem, count = struct.unpack_from(
            "<7I", payload, o)
        size = n * most * (3 if wide else 2)
        if (not varying and verts == n and 1 <= most <= 12
                and elem * count == size and o + 28 + size <= len(payload)):
            out["skin"] = (most, wide, np.frombuffer(payload, np.uint8, size,
                                                     o + 28))
    except struct.error:
        pass
    return out


# Where each buffer of a streamed level sits: ten (offset, size) pairs, -1
# standing for a buffer the model does not have.
_POSITION, _FRAME, _UV, _SKIN, _INDEX = 0, 1, 2, 4, 9


def _streamed(payload, end, bulk):
    """The same, for the game's own models: the buffers lie bare in a separate
    file, and a table of counts and offsets stands where they would be."""
    o = end + 4 + 2 * meshfix.u32(payload, end)
    _total, _flags, _count, size = struct.unpack_from("<IIii", payload, o)
    start = struct.unpack_from("<q", payload, o + 16)[0]
    if bulk is None or start < 0 or start + size > len(bulk):
        raise ValueError("this model's geometry is not where it should be")
    wide_index = payload[o + 24]
    v = struct.unpack_from("<36i", payload, o + 25)
    n_index, sets, n, full_uv, most, wide = v[0], v[1], v[2], v[3], v[10], v[13]
    spans = [v[16 + 2 * k:18 + 2 * k] for k in range(10)]

    def buffer(k, kind):
        at, length = spans[k]
        if at < 0 or at + length > size:
            raise ValueError("this model's geometry is not where it should be")
        return np.frombuffer(bulk, kind,
                             length // np.dtype(kind).itemsize, start + at)

    out = dict(n=n, sets=sets, pos=buffer(_POSITION, "<f4"),
               frames=buffer(_FRAME, np.uint8),
               uv=buffer(_UV, "<f4" if full_uv else "<f2"),
               index=buffer(_INDEX, f"<u{wide_index}"), skin=None)
    if len(out["index"]) != n_index or len(out["pos"]) != n * 3:
        raise ValueError("this model's geometry is not where it should be")
    if spans[_SKIN][1] == n * most * (3 if wide else 2) and most:
        out["skin"] = (most, wide, buffer(_SKIN, np.uint8))
    return out


def _weights(n, skin):
    """(bone numbers, weights), both (vertices, influences)."""
    most, wide, raw = skin
    raw = raw.reshape(n, -1)
    if wide:
        joints = raw[:, :most * 2].copy().view("<u2").astype(np.int32)
    else:
        joints = raw[:, :most].astype(np.int32)
    weights = raw[:, -most:].astype(np.float32)
    weights /= np.maximum(weights.sum(axis=1, keepdims=True), 1.0)
    return joints, weights


def _frames(n, raw):
    size = len(raw) // max(n, 1)
    if size == 4:
        words = raw.view("<u4")
        nrm, tan, _ = shader_decode.decode(words)
        ahead = words >> 31
    else:
        rows = raw.view(np.int8 if size == 8 else "<i2").reshape(n, 8)
        nrm, tan = rows[:, 4:7], rows[:, :3]
        ahead = rows[:, 7] >= 0
    unit = []
    for v in (nrm, tan):
        v = v.astype(np.float32)
        unit.append(v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True),
                                   1e-9))
    return (*unit, np.where(ahead, 1, -1).astype(np.float32))


def _paired(pos, tri):
    if len(tri) < 32:
        return False
    a, b, c = (pos[tri[:, k]] for k in range(3))
    spot = np.round((a + b + c) * 2e4).astype(np.int64)
    spot = spot @ np.array([1, 1 << 21, 1 << 42])
    order = np.argsort(spot, kind="stable")
    spot, face = spot[order], np.cross(b - a, c - a)[order]
    back = ((spot[1:] == spot[:-1])
            & (np.einsum("ij,ij->i", face[1:], face[:-1]) < 0))
    return bool(2 * back.sum() > 0.8 * len(tri))


def _two_eyes(pos, eye):
    at = pos[eye]
    a = at[0]
    b = at[np.linalg.norm(at - a, axis=1).argmax()]
    for _ in range(3):
        right = np.linalg.norm(at - a, axis=1) > np.linalg.norm(at - b, axis=1)
        if right.all() or not right.any():
            return [eye]
        a, b = at[~right].mean(axis=0), at[right].mean(axis=0)
    size = np.linalg.norm(at[right] - b, axis=1).max()
    return ([eye[~right], eye[right]] if np.linalg.norm(a - b) > 1.5 * size
            else [eye])


def _round_eye(nrm, tan, side, uv):
    """The normals of one eye, evened out around the middle of its iris. The
    game's have a dent there, which would break up what the eye mirrors."""
    at = uv.astype(float) - 0.5
    r = np.linalg.norm(at, axis=1)
    near = np.exp(-(r / 0.06) ** 2)
    if near.sum() < 1:
        return nrm
    ahead = near @ nrm
    ahead /= np.linalg.norm(ahead)
    out = at[:, :1] * tan + at[:, 1:] * np.cross(nrm, tan) * side[:, None]
    out -= (out @ ahead)[:, None] * ahead
    out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    tilt = np.arccos(np.clip(nrm @ ahead, -1, 1))
    odd = np.stack([r, r ** 3, r ** 5], axis=1)
    fit, *_ = np.linalg.lstsq(odd[r < 0.4], tilt[r < 0.4], rcond=None)
    even = np.cos(odd @ fit)[:, None] * ahead + np.sin(odd @ fit)[:, None] * out
    much = np.clip((0.36 - r) / 0.12, 0, 1)[:, None]
    return nrm + (even - nrm) * much


LID_SHADE = 0.0030


def _lid_shade(pos, eye, around):
    out = np.zeros(len(eye), np.float32)
    at, near = pos[eye], pos[around]
    low, high = at.min(axis=0) - 0.008, at.max(axis=0) + 0.008
    near = near[((near > low) & (near < high)).all(axis=1)]
    for k in range(0, len(near), 256):
        gap = near[None, k:k + 256] - at[:, None]
        far = np.linalg.norm(gap, axis=2)
        above = 0.62 + 0.38 * gap[:, :, 1] / np.maximum(far, 1e-9)
        out = np.maximum(out, (above * np.exp(-(far / LID_SHADE) ** 2))
                         .max(axis=1))
    return out


def model(world, pid, posed=True, motion=False):
    """
    One model as a reply: positions, normals, texture coordinates, movement
    and triangles, with its sections and materials described in the JSON.
    """
    src = world.home(pid)
    payload, pkg = _payload(src.package(pid))
    if payload is None:
        raise ValueError("there is no model in this file")
    after, info = skm.parse_head(payload, 0, len(payload), pkg, verbose=False)
    head = skm.parse_lod_header(payload, after)
    sections, end = _sections(payload, head)
    geo = (_inline(payload, end) if head["inlined"] else
           _streamed(payload, end, src.bulk(pid)))
    n = geo["n"]
    pos = geo["pos"].reshape(n, 3)
    nrm, tan, side = _frames(n, geo["frames"])
    uv = geo["uv"].reshape(n, geo["sets"], 2)
    index = geo["index"].astype("<u4")

    alive = np.zeros((n, 4), np.uint8)
    names, parents, poses = _bones(payload, after, info)
    person, marks = False, {}
    quadruped = playback.skeleton("PC0004") in pkg.names
    code, loops, bounds = None, [], None
    if geo["skin"] and len(poses) == len(names):
        joints, weights = _weights(n, geo["skin"])
        for sec in sections:
            a, b = sec["first"], sec["first"] + sec["n_vertices"]
            if len(sec["bones"]):
                joints[a:b] = sec["bones"][
                    np.minimum(joints[a:b], len(sec["bones"]) - 1)]
        joints = np.minimum(joints, len(names) - 1)
        stance = pose.relaxed(names, parents, poses, quadruped=quadruped)
        person = stance is not None
        if person:
            matrices, marks, bind, relaxed = stance
            if motion and posed:
                code, loops = playback.available(game(), pkg.names)
            if motion:
                move = pose.life(names, parents, poses)
                # Round once after blending. Summing rounded bytes can wrap
                # a fully weighted vertex from 256 to zero.
                life = np.zeros((n, 2), np.float32)
                for k in range(joints.shape[1]):
                    life += move[joints[:, k]] * weights[:, k, None]
                pose.steady_details(pos, index, life[:, 1])
                alive[:, :2] = np.rint(life * 255).clip(0, 255)
            if loops:
                bounds, _ = pose.skin(pos.astype(np.float32), (), joints, weights, matrices)
            elif posed:
                pos, (nrm, tan) = pose.skin(
                    pos.astype(np.float32), (nrm, tan), joints, weights,
                    matrices)

    # The game counts Z up and centimetres; the viewer Y up and metres.
    # Swapping two axes also turns left-handed into right-handed.
    # A person is also turned to face the viewer.
    view = np.array([[1, 0, 0], [0, 0, 1], [0, 1, 0]], dtype=np.float32)
    if person:
        x, y, _z = marks.pop("ahead")
        view = np.array([[y, 0, -x], [0, 1, 0], [x, 0, y]], np.float32) @ view
    rig, influences, expressions = None, {}, []
    if loops:
        rig, influences = pose.motion_rig(names, parents, bind, relaxed, view, joints, weights)
        if any(row[0] == "C_FaceBase_a" for row in rig):
            expressions = [key for key in playback.FACES if game().has(playback.package(code, key))]
    elif motion and pid == playback.weapon_id("PC0002") and geo["skin"] and len(poses) == len(names):
        # The gloves have their own reference skeleton but no lower body.
        bind = pose._world(pose.local_matrices(poses), parents)
        rig, influences = pose.motion_rig(names, parents, bind, bind, view, joints, weights)
    pos = ((pos @ view.T) * 0.01).astype("<f4")
    nrm, tan = nrm @ view.T, tan @ view.T
    marks = {k: ((view @ v) * 0.01).tolist() for k, v in marks.items()}
    side = -side                        # the swap mirrors this one
    index = _facing_out(pos, nrm, index)

    deps = src.deps(pid)
    materials = []
    for obj, slot, _uv in info["materials"]:
        imp = pkg.imports[-obj - 1] if -len(pkg.imports) <= obj <= -1 else 0
        m = material(world, imp, deps)
        m["slot"] = slot
        materials.append(m)

    parts = [dict(start=s["base_index"], count=s["n_triangles"] * 3,
                  material=s["material_index"], off=s["disabled"])
             for s in sections]
    tri = index.reshape(-1, 3)
    faces = {}
    for section, s in enumerate(parts):
        m = materials[s["material"]] if s["material"] < len(materials) else {}
        own = tri[s["start"] // 3:s["start"] // 3 + s["count"] // 3]
        if "coverage" in m.get("textures", ()):
            s["paired"] = _paired(pos, own)
            if m.get("coverageSurface") and isinstance(src, Mod):
                from gui import opacity
                texture_id = int(m["textures"]["coverage"], 16)
                if texture_id in src.chunks:
                    saved = opacity.settings(src.package(texture_id))
                    if saved:
                        layout = meshparts.read_export(payload, 0, payload, {})
                        groups = opacity.restore(payload, layout, section, saved[1])["groups"]
                        s["opacity"] = saved[0]
                        s["fades"] = [g for g in groups if g["opacity"] < 100]
        if m.get("kind") in ("eye", "skin"):
            faces.setdefault(m["kind"], []).append(np.unique(own))
    for eyes in faces.get("eye", ()):
        for eye in _two_eyes(pos, eyes):
            nrm[eye] = _round_eye(nrm[eye], tan[eye], side[eye], uv[eye, 0])
            if "skin" in faces:
                alive[eye, 3] = np.round(
                    255 * _lid_shade(pos, eye, np.concatenate(faces["skin"])))

    shown = [s for s in parts if not s["off"]] or parts
    used = np.unique(np.concatenate(
        [index[s["start"]:s["start"] + s["count"]] for s in shown])) \
        if shown else np.arange(n)
    bounds = pos if bounds is None else bounds @ view.T * 0.01
    seen = bounds[used] if len(used) else bounds
    normal, tangent = np.zeros((n, 4), "<i2"), np.zeros((n, 4), np.int8)
    normal[:, :3] = np.round(nrm * 32767).clip(-32767, 32767)
    tangent[:, :3] = np.round(tan * 127).clip(-127, 127)
    tangent[:, 3] = 127 * side
    sets = {("uv", "uv1", "uv2")[k]: uv[:, k].astype("<f2")
            for k in range(min(geo["sets"], 3))}
    return pack(dict(
        name=pkgedit.package_name_of(pkg).rsplit("/", 1)[-1],
        vertices=n, triangles=len(index) // 3, person=person,
        marks=marks, rig=rig, code=code, loops=loops, quadruped=quadruped and person,
        attacks=[(key, label) for key, label in playback.ATTACKS.get(code, {}).items()
                 if game().has(playback.package(code, key))],
        expressions=expressions,
        equipment=playback.equipment(game(), code) if loops else None,
        low=seen.min(axis=0).tolist(), high=seen.max(axis=0).tolist(),
        parts=parts, materials=materials,
        editable=meshparts._further(payload, head["first_level"],
                                    head["n_lods"]) is not None,
    ), dict(position=pos, normal=normal, tangent=tangent, alive=alive,
            index=index, **sets, **influences))


def _facing_out(pos, nrm, index):
    """The triangles wound so that their front is where the normals point."""
    tri = index.reshape(-1, 3)
    some = tri[::max(1, len(tri) // 4000)]
    a, b, c = (pos[some[:, k]] for k in range(3))
    face = np.cross(b - a, c - a)
    if np.einsum("ij,ij->i", face, nrm[some].sum(axis=1)).sum() < 0:
        index = tri[:, [0, 2, 1]].ravel()
    return np.ascontiguousarray(index)
