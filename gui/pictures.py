"""
pictures.py -- flat pictures: the artwork authors ship, and rendered portraits.

A Dresscode mod carries its own menu artwork as a texture. Browsers cannot show
one, so it is decoded here and sent as a PNG. Portraits are drawn by the page
itself on the 3D stage and handed back. Both are kept until the mod changes.
"""

import json
import os
import struct
import threading
import zlib

import numpy as np

from gui import preview
from gui import settings

# Changes when portraits are drawn differently, so old ones are drawn again.
LOOK = 3


def _colour_blocks(raw, opaque, every):
    """DXT colour blocks, 8 bytes each, as (blocks, pixels) packed RGBA."""
    ends = raw[:, :4].copy().view("<u2").astype(np.uint32)
    bits = raw[:, 4:8].copy().view("<u4")
    rgb = np.stack([(ends >> 11 & 31) * 527 + 23 >> 6,
                    (ends >> 5 & 63) * 259 + 33 >> 6,
                    (ends & 31) * 527 + 23 >> 6], axis=2)
    a, b = rgb[:, 0], rgb[:, 1]
    four = (ends[:, 0] > ends[:, 1])[:, None] | opaque
    pal = np.stack([a, b, np.where(four, (2 * a + b) // 3, (a + b) // 2),
                    np.where(four, (a + 2 * b) // 3, 0)], axis=1)
    pal = pal[:, :, 0] | pal[:, :, 1] << 8 | pal[:, :, 2] << 16 | 255 << 24
    which = np.arange(16, dtype=np.uint32).reshape(4, 4)[::every, ::every]
    pick = (bits >> 2 * which.ravel()) & 3
    first = 4 * np.arange(len(raw), dtype=np.uint32)
    return pal.astype("<u4").ravel()[pick + first[:, None]]


def can_show(tex):
    """Whether artwork() has a picture of this, a read_texture() answer."""
    return bool(tex) and preview.FORMATS.get(tex["format"], [""])[0] in (
        "rgba8", "bc1", "bc3")


def decode(kind, w, h, raw, every=1):
    """
    (h, w, 4) RGBA bytes without the transparency, or None for a format nothing
    here needs. With `every` at 2 only each second pixel of each second row:
    enough for a picture that is made much smaller, for a quarter of the work.
    """
    if kind == "rgba8":
        return np.frombuffer(raw, np.uint8).reshape(h, w, 4)[::every, ::every]
    if kind not in ("bc1", "bc3"):
        return None
    b = np.frombuffer(raw, np.uint8).reshape(-1, 8 if kind == "bc1" else 16)
    out = _colour_blocks(b[:, -8:], kind == "bc3", every)
    bw, bh, side = (w + 3) // 4, (h + 3) // 4, 4 // every
    out = out.reshape(bh, bw, side, side).transpose(0, 2, 1, 3)
    out = out.reshape(bh * side, bw * side).view(np.uint8)
    return out.reshape(bh * side, bw * side, 4)[:-(-h // every), :-(-w // every)]


def _smaller(img, step):
    """Every `step` x `step` pixels as their average."""
    h, w = img.shape[0] // step, img.shape[1] // step
    img = img[:h * step, :w * step].reshape(h, step, -1)
    img = img.sum(axis=1, dtype=np.uint32).reshape(h, w, step, -1)
    return (img.sum(axis=2) // step ** 2).astype(np.uint8)


def png(image):
    """An (h, w, 3 or 4) byte array as a PNG file."""
    h, w, n = image.shape
    rows = np.zeros((h, 1 + w * n), np.uint8)
    rows[:, 1:] = image.reshape(h, -1)

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data)))

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8,
                                         6 if n == 4 else 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows.tobytes(), 3))
            + chunk(b"IEND", b""))


def artwork(world, pid, largest=720):
    """A texture as a PNG no larger than `largest`, or None."""
    block = preview.texture(world, pid, largest)
    if block is None:
        return None
    n = struct.unpack_from("<I", block)[0]
    info = json.loads(block[4:4 + n])
    w, h = info["mips"][0]
    at, size = info["at"]["mip0"]
    # Much larger only when it comes in this one size.
    every = 2 if max(w, h) > 3 * largest else 1
    img = decode(info["format"], w, h, block[4 + n + at:4 + n + at + size],
                 every)
    if img is None:
        return None
    step = -(-max(img.shape[:2]) // largest)
    if step > 1:
        img = _smaller(img, step)
    return png(img[:, :, :3])


# ---------------------------------------------------------------------------
# Portraits
# ---------------------------------------------------------------------------

_touching = threading.Lock()            # the folder, one change at a time


def _folder():
    d = os.path.join(settings.data_dir(), "pictures")
    os.makedirs(d, exist_ok=True)
    return d


def portrait_path(name):
    return os.path.join(_folder(), f"{name}-{LOOK}.pic")


def art_path(name, pid, largest):
    return os.path.join(_folder(), f"{name}-{LOOK}-{pid:016x}-{largest}.pic")


def kind_of(data):
    """The type of a picture the page made, by its first bytes, or None."""
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return "image/png" if data[:8] == b"\x89PNG\r\n\x1a\n" else None


def _keep(path, data):
    with _touching:
        with open(path + ".new", "wb") as f:
            f.write(data)
        os.replace(path + ".new", path)


def keep_portrait(name, data):
    if kind_of(data) is None or len(data) > 4 << 20:
        return False
    _keep(portrait_path(name), data)
    return True


def art(name, pid, largest, world):
    """
    artwork(), and kept from then on for the mod called `name`. `world` is a
    function: what is kept is found without opening the mod.
    """
    path = art_path(name, pid, largest)
    if os.path.isfile(path):
        with open(path, "rb") as f:
            return f.read()
    got = artwork(world(), pid, largest)
    if got:
        try:
            _keep(path, got)
        except OSError:
            pass                        # a full disk costs speed, not pictures
    return got


def rename(old, new):
    """A mod's pictures, now that it is called something else."""
    with _touching:
        for f in os.listdir(_folder()):
            if f.startswith(f"{old}-{LOOK}"):
                try:
                    os.replace(os.path.join(_folder(), f), os.path.join(
                        _folder(), new + f[len(old):]))
                except OSError:
                    pass


def tidy(names):
    """Forget the pictures of mods that are gone or have changed."""
    keep = {f"{n}-{LOOK}" for n in names}
    with _touching:
        for f in os.listdir(_folder()):
            mod = "-".join(os.path.splitext(f)[0].split("-")[:4])
            if mod not in keep and not f.startswith("stock-"):
                try:
                    os.remove(os.path.join(_folder(), f))
                except OSError:
                    pass
