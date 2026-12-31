"""Read-only stage playback. Only named body loops from the installed game
are eligible. No packages or motion files are written by the viewer.
"""
import math
import os
import struct
import subprocess
import sys

import numpy as np

import cityhash
import zen

PLAYERS = {"PC0000": "Cloud", "PC0001": "Barret", "PC0002": "Tifa",
           "PC0003": "Aerith", "PC0004": "RedXIII", "PC0005": "Yuffie"}
# The hand socket is used in combat, not the stowed weapon on the back.
# Barret's gun replaces his forearm. Tifa wears a second skinned mesh.
EQUIPMENT = {
    "PC0000": ("BusterSword", "R_Weapon_a"),
    "PC0001": ("GatlingGun", "R_Forearm_a"),
    "PC0002": ("LeatherGlove", None),
    "PC0003": ("GuardRod", "R_Weapon_a"),
    "PC0004": ("MythrilColor", "C_Weapon_a"),
    "PC0005": ("Shuriken", "R_Weapon_a"),
}


def weapon_id(code):
    prefix = "WE" + code[2:] + "_00"
    folder = f"{prefix}_{PLAYERS[code]}_{EQUIPMENT[code][0]}"
    return cityhash.package_id(f"/Game/Character/Weapon/{folder}/Model/{prefix}")


def equipment(game, code):
    pid = weapon_id(code)
    if game.has(pid):
        return dict(pid=f"{pid:016x}", bone=EQUIPMENT[code][1],
                    wearable=code in ("PC0001", "PC0002", "PC0004"))


LOOPS = {
    "idle": "Neutral00/N_Idle01_1",
    "walk": "Neutral00/N_Walk01_1",
    "jog": "Neutral00/N_Run02_1",
    "run": "Neutral00/N_Run01_1",
    "battle": "Battle00/B_Idle01_1",
    "guard": "Battle00/B_Guard01_1",
    "shop": "Neutral00/N_ShopIdle01_1",
    "talk": "Neutral00/N_TalkIdle02_1",
    **{f"idle{i}": f"Neutral00/N_Idle{i:02d}_1" for i in range(2, 7)},
}
HERE = os.path.dirname(os.path.abspath(__file__))
PLAYER = os.path.join(HERE if getattr(sys, "frozen", False) else
                      os.path.join(os.path.dirname(HERE), "third_party", "build"), "player.exe")


def skeleton(code):
    return f"/Game/Character/Player/{code}_00_{PLAYERS[code]}_Standard/Model/{code}_00_Skeleton"


def package(code, key):
    return cityhash.package_id(f"/Game/Motion/Player/{code}_{PLAYERS[code]}/{LOOPS[key]}")


def available(game, names):
    if os.name == "nt" and os.path.isfile(PLAYER):
        for code in PLAYERS:
            if skeleton(code) in names:
                if game.has(cityhash.package_id(skeleton(code))):
                    return code, [key for key in LOOPS if game.has(package(code, key))]
    return None, []


def _bones(data):
    # The skeleton's reference array pairs a name and parent with each transform.
    pkg = zen.ZenPackage(data)
    for offset in range(pkg.export_data_start(), len(data) - 16):
        count, = struct.unpack_from("<i", data, offset)
        if not 2 <= count <= 4096 or offset + 8 + 52 * count > len(data):
            continue
        if struct.unpack_from("<i", data, offset + 4 + 12 * count)[0] != count:
            continue
        names = []
        for i in range(count):
            index, serial, parent = struct.unpack_from("<IIi", data, offset + 4 + i * 12)
            if index >= len(pkg.names) or not (parent == -1 if not i else 0 <= parent < i):
                break
            names.append(pkg.names[index] + (f"_{serial - 1}" if serial else ""))
        else:
            return names
    raise ValueError("Missing reference skeleton")


def _tracks(data, count, bones):
    # Animation Kit checks both copies of the bone map. One uses tagged
    # integers and the other is the plain index list used by the player.
    tag = struct.pack("<I", count)
    at = data.find(tag)
    while at >= 0:
        p, indices = at + 4, []
        for _ in range(count):
            kind, = struct.unpack_from("<H", data, p)
            if kind == 0x380 and data[p + 2] == 1:
                indices.append(0)
                p += 3
            elif kind == 0x300:
                indices.append(struct.unpack_from("<I", data, p + 2)[0])
                p += 6
            else:
                break
        if len(set(indices)) == count and max(indices) < len(bones):
            if data.count(tag + struct.pack(f"<{count}I", *indices)) == 1:
                return [bones[i] for i in indices]
        at = data.find(tag, at + 1)
    raise ValueError("Inconsistent track map")


def play(game, code, key):
    if code not in PLAYERS or key not in LOOPS:
        raise ValueError("Unknown motion")
    ref = skeleton(code)
    data = game.package(package(code, key))
    if not data or ref not in zen.ZenPackage(data).names:
        raise ValueError("No compatible animation")
    tag = struct.pack("<I", 0xac10ac10)
    at = data.find(tag) - 8
    if at < 0 or data.count(tag) != 1:
        raise ValueError("Missing body stream")
    size, count = struct.unpack_from("<I12xH", data, at)
    if not 64 <= size <= 4 << 20 or at + size > len(data) or not 1 <= count <= 256:
        raise ValueError("Invalid stream bounds")
    bones = _bones(game.package(cityhash.package_id(ref)))
    tracks = _tracks(data, count, bones)
    reply = subprocess.run([PLAYER], input=struct.pack("<I", size) + data[at:at + size],
                           stdout=subprocess.PIPE, timeout=6, check=True,
                           creationflags=subprocess.CREATE_NO_WINDOW).stdout
    rate, frames = struct.unpack_from("<fI", reply)
    samples = np.frombuffer(reply, "<f4", offset=8).reshape(frames, count, 7)
    if not math.isfinite(rate) or rate <= 0 or not np.isfinite(samples).all():
        raise ValueError("Invalid motion")
    info = dict(tracks=tracks, frames=frames, rate=rate)
    return info, dict(samples=samples)
