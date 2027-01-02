"""
pose.py -- stands a costume in a relaxed pose instead of its stiff rest pose.

A model file stores its character in the pose it was rigged in: arms held out,
fingers straight. Drawn like that, every costume looks like a shop dummy. The
bones and skin weights are in the same file, so the model can be posed the way
the game does it -- turn a few bones, let the skin follow.

Everything is worked out from where the bones ARE rather than from fixed
angles, because the characters are built differently: the arm is aimed at a
point beside the hip whatever angle it started from. A model without the
expected bones (a weapon, an animal) is left exactly as it is.

The second half says how much each vertex may MOVE. The viewer adds a slow
breath and lets hair and cloth drift; what counts as hair or cloth is read
from the bones the game itself simulates (their names end in _Phy).

Coordinates here are the game's: centimetres, Z up.
"""

import re

import numpy as np

UP = np.array([0.0, 0.0, 1.0])

# Bones the game simulates that should drift. Matching words rather than every
# _Phy bone keeps the body itself still -- soft-body bones carry the same
# ending.
LOOSE = re.compile(r"hair|skirt|cape|coat|cloak|ribbon|earring|cloth|sleeve|"
                   r"scarf|dress|hem|tassel|string|strap|bangs|ponytail|"
                   r"jacket|veil|feather|wing|necklace|tail|frill|lace", re.I)

# How far along a chain (cm) a bone has to sit before it moves at full strength.
LOOSE_REACH = 45.0


def _unit(v):
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-9 else v


def _axis_angle(axis, degrees):
    """Rotation matrix for a turn of `degrees` around `axis`."""
    x, y, z = _unit(np.asarray(axis, dtype=np.float64))
    a = np.radians(degrees)
    c, s, t = np.cos(a), np.sin(a), 1.0 - np.cos(a)
    return np.array([[t * x * x + c, t * x * y - s * z, t * x * z + s * y],
                     [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
                     [t * x * z - s * y, t * y * z + s * x, t * z * z + c]])


def _arc(a, b):
    """The shortest turn taking direction `a` onto direction `b`."""
    a, b = _unit(a), _unit(b)
    axis = np.cross(a, b)
    s = float(np.linalg.norm(axis))
    if s < 1e-9:
        return np.eye(3)
    return _axis_angle(axis, np.degrees(np.arctan2(s, float(a @ b))))


def local_matrices(poses):
    """(bones, 4, 4) from the stored (quaternion, position, scale) rows."""
    n = len(poses)
    x, y, z, w = (poses[:, k] for k in range(4))
    m = np.zeros((n, 4, 4))
    m[:, 0, 0] = 1 - 2 * (y * y + z * z)
    m[:, 0, 1] = 2 * (x * y - w * z)
    m[:, 0, 2] = 2 * (x * z + w * y)
    m[:, 1, 0] = 2 * (x * y + w * z)
    m[:, 1, 1] = 1 - 2 * (x * x + z * z)
    m[:, 1, 2] = 2 * (y * z - w * x)
    m[:, 2, 0] = 2 * (x * z - w * y)
    m[:, 2, 1] = 2 * (y * z + w * x)
    m[:, 2, 2] = 1 - 2 * (x * x + y * y)
    m[:, :3, :3] *= poses[:, None, 7:10]
    m[:, :3, 3] = poses[:, 4:7]
    m[:, 3, 3] = 1.0
    return m


def _world(local, parents, turns=None, moves=None):
    """Every bone's place in the model. `turns` maps a bone to a function that
    says how to rotate it once its parents are in place, `moves` to a nudge in
    centimetres; its own children, which always come later, follow."""
    out = np.zeros_like(local)
    for i, p in enumerate(parents):
        m = out[p] @ local[i] if 0 <= p < i else local[i].copy()
        turn = turns.get(i) if turns else None
        if turn is not None:
            m[:3, :3] = turn(m, out) @ m[:3, :3]
        if moves and i in moves:
            m[:3, 3] += moves[i]
        out[i] = m
    return out


def lid_weight(name):
    """How far an eyelid bone comes down: most in the middle of the eye."""
    if name[1:].startswith("_Ulash"):
        return 1.0
    if name[1:].startswith("_Ulid_"):
        return {"A": 0.55, "B": 0.9, "C": 1.0, "D": 0.9, "E": 0.55}.get(
            name[-1], 0.0)
    return 0.0


FINGERS = ("Index", "Middle", "Ring", "Pinky")


def relaxed(names, parents, poses, *, quadruped=False):
    """
    One (3, 4) matrix per bone that carries a vertex from the rest pose to the
    relaxed one, and where things are: head, chest and hips, and which way is
    ahead, plus the bind and relaxed transforms. None for unsupported rigs.
    """
    at = {}
    for i, n in enumerate(names):
        at.setdefault(n, i)
    need = ["C_Hip_a", "C_Spine_a", "C_Head_a"] + [
        f"{s}_{b}_a" for s in "LR" for b in
        ("UpperArm", "Forearm", "Hand", "UpperLeg", "Foreleg", "Foot", "Toe")]
    if quadruped:
        need += ["C_Tail_a", "C_Neck_b", "C_Weapon_a"]
        need += [f"{s}_{b}_a" for s in "LR" for b in ("FingerBase", "FootFingerBase")]
    elif "C_Tail_a" in at and "C_Neck_b" in at:
        return None
    if any(n not in at for n in need):
        return None

    local = local_matrices(poses)
    bind = _world(local, parents)
    place = bind[:, :3, 3]

    if quadruped:
        # Red's reference stance already has all four paws on the ground.
        ahead = place[at["C_Head_a"]] - place[at["C_Hip_a"]]
    else:
        ahead = sum(place[at[f"{s}_Toe_a"]] - place[at[f"{s}_Foot_a"]] for s in "LR")
    ahead[2] = 0
    ahead = _unit(ahead)
    if not np.isfinite(ahead).all() or np.linalg.norm(ahead) < 0.5:
        return None
    if quadruped:
        return _stance(at, bind, bind, ahead)

    def reach(bone, child, m):
        """Where `child` would be seen from `bone`, with `bone` as it is now."""
        return m[:3, :3] @ local[at[child]][:3, 3]

    turns = {}

    def aim(bone, child, target):
        turns[at[bone]] = lambda m, _out: _arc(reach(bone, child, m), target)

    def spin(bone, axis, degrees):
        if bone in at:
            r = _axis_angle(axis, degrees)
            turns[at[bone]] = lambda _m, _out: r

    for s in "LR":
        out = place[at[f"{s}_UpperArm_a"]] - place[at["C_Spine_a"]]
        out[2] = 0
        out = _unit(out)
        slope = _unit(place[at[f"{s}_Forearm_a"]] - place[at[f"{s}_UpperArm_a"]])
        # Only bring an arm DOWN: a model rigged with its arms already lower
        # than this was made that way on purpose.
        if slope @ -UP > np.cos(np.radians(16)):
            continue
        shoulder = f"{s}_Shoulder_a"
        if shoulder in at:
            spin(shoulder, np.cross(out, -UP), 3.5)
        aim(f"{s}_UpperArm_a", f"{s}_Forearm_a",
            -UP * np.cos(np.radians(15)) + out * np.sin(np.radians(15))
            - ahead * 0.06)
        aim(f"{s}_Forearm_a", f"{s}_Hand_a",
            -UP * np.cos(np.radians(9)) + out * np.sin(np.radians(9))
            + ahead * 0.20)
        base = [f"{s}_{f}_a" for f in FINGERS if f"{s}_{f}_a" in at]
        if len(base) == 4:
            hand = place[at[f"{s}_Hand_a"]]
            along = _unit(np.mean([place[at[b]] for b in base], axis=0) - hand)
            across = place[at[base[0]]] - place[at[base[3]]]
            palm = _unit(np.cross(along, across)) * (1 if s == "R" else -1)
            hinge_local = bind[at[f"{s}_Hand_a"]][:3, :3].T @ np.cross(along, palm)
            for k, f in enumerate(FINGERS):
                for joint, deg in (("a", 10 + 2 * k), ("b", 17 + 2 * k), ("c", 12)):
                    bone = f"{s}_{f}_{joint}"
                    if bone in at:
                        turns[at[bone]] = _curl(at[f"{s}_Hand_a"], hinge_local, deg)

    # A little asymmetry is most of what separates standing from being stood.
    spin("C_Spine_b", UP, 2.0)
    spin("C_Spine_d", UP, 2.5)
    spin("C_Neck_a", UP, -2.0)
    spin("C_Head_a", UP, -4.0)

    # Rigged faces have their eyes wide open. Letting the upper lids down a
    # little is the difference between looking and staring.
    lids = {i: -0.17 * UP * lid_weight(n) for i, n in enumerate(names)
            if lid_weight(n)}

    posed = _world(local, parents, turns, lids)
    return _stance(at, bind, posed, ahead)


def _stance(at, bind, posed, ahead):
    marks = {k: posed[at[b]][:3, 3] for k, b in
             (("head", "C_Head_a"), ("hips", "C_Hip_a"),
              ("chest", "C_Spine_d"), ("leftFoot", "L_Foot_a"),
              ("leftToe", "L_Toe_a"), ("rightFoot", "R_Foot_a"),
              ("rightToe", "R_Toe_a")) if b in at}
    marks["ahead"] = ahead
    return (posed @ np.linalg.inv(bind))[:, :3, :4], marks, bind, posed


def motion_rig(names, parents, bind, posed, view, joints, weights):
    """Keep the original bind pose so a moving joint is skinned only once."""
    controls = {"Trans", "C_Hip_a", "C_Head_a", "C_Neck_a", "C_Spine_a", "C_Spine_b",
                "C_Spine_c", "C_Spine_d"}
    controls.update(f"{side}_{name}_a" for side in "LR" for name in (
        "Shoulder", "UpperArm", "Forearm", "Hand", "UpperLeg", "Foreleg", "Foot", "Toe", "Weapon"))
    controls.update(f"{side}_{name}_{joint}" for side in "LR"
                    for name in (*FINGERS, "Thumb") for joint in "abc")
    controls.update(name for name in names if lid_weight(name))
    if "C_Tail_a" in names and "C_Neck_b" in names:
        controls.update(("C_Neck_b", "C_Weapon_Spo", "C_Weapon_a", "C_FireA_a"))
        controls.update(f"C_Tail_{joint}" for joint in "abcdefghi")
        controls.update(f"{side}_{joint}" for side in "LR" for joint in (
            "Hand_b", "FingerBase_a", "Toe_b", "FootFingerBase_a"))
        controls.update(f"{side}_Foot{finger}_{joint}" for side in "LR"
                        for finger in FINGERS for joint in "abc")
    # Keep facial controls in their original parent space, including the jaw.
    # Some exporters double the joint count with unused "_end" bones.
    if "C_FaceBase_a" in names:
        face = set()
        for i, (name, parent) in enumerate(zip(names, parents)):
            if name == "C_FaceBase_a" or (0 <= parent < i and names[parent] in face
                                           and not name.lower().endswith("_end")):
                face.add(name)
        required = {"L_Ucor", "R_Ucor", "L_Brow_A", "R_Brow_A"}
        if required <= face and len(controls | face) <= 255:
            used = np.zeros(len(names), dtype=bool)
            used[joints[weights > 0]] = True
            if all(used[names.index(n)] for n in required):
                controls.update(face)
    # Keep local axes intact for the game's bone tracks. Only the root turns
    # to face the camera. Each local transform swaps Z and Y and uses metres.
    swap = np.eye(4)[[0, 2, 1, 3]]
    root = np.eye(4)
    root[:3, :3] = view @ swap[:3, :3]
    base = root.T.flatten().tolist()
    rig = [("root", -1, base, base)]
    kept = [None]
    owner = np.zeros(len(names), np.uint8)

    def local(world, child, parent):
        m = world[child]
        if parent is not None:
            m = np.linalg.solve(world[parent], m)
        m = swap @ m @ swap
        m[:3, 3] *= 0.01
        return m.T.flatten().tolist()

    for i, (name, parent) in enumerate(zip(names, parents)):
        ancestor = owner[parent] if 0 <= parent < i else 0
        if name in controls:
            controls.remove(name)
            owner[i] = len(rig)
            ref = kept[ancestor]
            rig.append((name, int(ancestor), local(bind, i, ref), local(posed, i, ref)))
            kept.append(i)
        else:
            owner[i] = ancestor

    # Twist, hair and finger bones can all resolve to the same moving parent.
    # Combine their weights before choosing the four influences WebGL uses.
    ids = owner[joints]
    w = weights.copy()
    for k in range(1, w.shape[1]):
        rows = np.flatnonzero(w[:, k])
        matches = ids[rows, :k] == ids[rows, k, None]
        keep = matches.any(axis=1)
        rows = rows[keep]
        w[rows, matches[keep].argmax(axis=1)] += w[rows, k]
        w[rows, k] = 0
    if w.shape[1] > 4:
        best = np.argsort(-w, axis=1)[:, :4]
        ids = np.take_along_axis(ids, best, axis=1)
        w = np.take_along_axis(w, best, axis=1)
    elif w.shape[1] < 4:
        pad = ((0, 0), (0, 4 - w.shape[1]))
        ids, w = np.pad(ids, pad), np.pad(w, pad)
    totals = w.cumsum(axis=1)
    totals[totals[:, -1] == 0] = 1
    ends = np.rint(totals * (255 / totals[:, -1:])).astype(np.uint8)
    return rig, dict(skinIndex=ids, skinWeight=np.diff(ends, axis=1, prepend=np.uint8(0)))


def _curl(hand, hinge_local, degrees):
    """A finger's bend, around an axis that belongs to the hand -- so it is
    looked up when the finger is reached, after the arm has moved."""
    return lambda _m, out: _axis_angle(out[hand][:3, :3] @ hinge_local, degrees)


def life(names, parents, poses):
    """
    How each bone moves on its own, as (bones, 2) values from 0 to 1:

        0  drift   hair and cloth, growing along the chain
        1  rise    lifted by a breath: the upper body and all it carries
    """
    n = len(names)
    out = np.zeros((n, 2), dtype=np.float32)
    length = np.zeros(n)
    chest = {"C_Spine_c": 0.5, "C_Spine_d": 1.0}
    for i, name in enumerate(names):
        p = parents[i]
        up = out[p] if 0 <= p < i else np.zeros(2)
        out[i, 1] = max(up[1], chest.get(name, 0.0))
        if LOOSE.search(name):
            step = float(np.linalg.norm(poses[i, 4:7]))
            length[i] = (length[p] if 0 <= p < i else 0.0) + (
                step if 0 <= p < i and LOOSE.search(names[p]) else 0.0)
            out[i, 0] = min(1.0, length[i] / LOOSE_REACH)
        elif 0 <= p < i:
            out[i, 0] = up[0]
            length[i] = length[p]
    return out


def steady_details(pos, index, rise):
    """Give each small disconnected detail one breathing weight. Coordinates in cm."""
    # Merge triangle corners into islands. Link roots only toward lower IDs,
    # compressing paths between passes so long strips converge quickly.
    roots = np.arange(len(pos), dtype=np.int32)
    while True:
        corners = roots[index].reshape(-1, 3)
        mixed = (corners[:, 0] != corners[:, 1]) | (corners[:, 0] != corners[:, 2])
        if not mixed.any():
            break
        corners = corners[mixed]
        np.minimum.at(roots, corners, corners.min(axis=1, keepdims=True))
        while not np.array_equal(roots, roots[roots]):
            roots = roots[roots]
    # Leave large surfaces free to bend with the torso.
    small = np.ones(len(pos), dtype=bool)
    for axis in pos.T:
        low, high = axis.copy(), axis.copy()
        np.minimum.at(low, roots, axis)
        np.maximum.at(high, roots, axis)
        small &= high - low <= 4.0
    count = np.bincount(roots, minlength=len(pos))
    selected = small[roots] & (count[roots] > 1)
    ids = roots[selected]
    rise[selected] = np.bincount(roots, weights=rise)[ids] / count[ids]


def skin(positions, directions, joints, weights, matrices):
    pos = np.zeros_like(positions)
    turned = [np.zeros_like(d) for d in directions]
    m = matrices.astype(np.float32)
    for k in range(joints.shape[1]):
        w = weights[:, k]
        some = np.flatnonzero(w)
        if not len(some):
            continue
        t = m[joints[some, k]]
        ww = w[some, None]
        pos[some] += ww * (np.einsum("nij,nj->ni", t[:, :, :3], positions[some])
                           + t[:, :, 3])
        for d, out in zip(directions, turned):
            out[some] += ww * np.einsum("nij,nj->ni", t[:, :, :3], d[some])
    none = weights.sum(axis=1) < 1e-6
    pos[none] = positions[none]
    for d, out in zip(directions, turned):
        out[none] = d[none]
        out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    return pos, turned
