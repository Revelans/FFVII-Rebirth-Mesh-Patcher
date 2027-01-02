"""Build skinned render sections for a selection from one costume."""
from pathlib import Path
import struct

import numpy as np

import conheader
import pkgedit
import rename
import zen
from meshedit import meshfix, meshparts, shader_decode, skm
from gui import pose, preview
from gui.server import Problem


def require(ok, message="This mesh uses an unsupported vertex layout."):
    if not ok:
        raise Problem(message)


def u32(*values):
    return struct.pack("<" + "I" * len(values), *values)


class Mesh:
    def __init__(self, data):
        self.data = data
        require(data, "The selected model is no longer available.")
        p, z = preview._payload(data)
        self.p, self.z = p, z
        require(p and sum(e["cls"] == skm.SKELETAL_MESH for e in z.exports) == 1)
        after, self.info = skm.parse_head(p, 0, len(p), z, verbose=False)
        h = self.head = skm.parse_lod_header(p, after)
        require(h["n_lods"] == 1 and h["inlined"],
                "Transplants need a mod with one built-in level of detail.")
        self.sections, self.end = preview._sections(p, h)
        self.geo = preview._inline(p, self.end)
        self.buf = meshfix._walk_vertex_buffers(p, self.end)
        require(self.geo["skin"] and sum(s["n_vertices"] for s in self.sections) == self.geo["n"])
        self.names, self.parents, self.poses = preview._bones(p, after, self.info)
        stance = pose.relaxed(self.names, self.parents, self.poses,
                              quadruped="C_Tail_a" in self.names and "C_Neck_b" in self.names)
        require(stance, "This model has no compatible character skeleton.")
        _, marks, self.bind, self.relaxed = stance
        x, y, _ = marks["ahead"]
        self.view = np.array([[y, -x, 0], [0, 0, 1], [x, y, 0]], dtype=float)


class Part:
    def __init__(self, target, donor, args, src=None):
        self.target = target
        pid = int(args["source"], 16)
        src = self.src = src or Mesh(donor.package(pid))
        i = int(args["section"])
        require(0 <= i < len(src.sections), "Choose a donor part.")
        s = src.sections[i]
        geo = src.geo
        indices = geo["index"][s["base_index"]:s["base_index"] + 3 * s["n_triangles"]]
        piece = int(args.get("piece", -1))
        selected = args.get("pieces", [piece] if piece >= 0 else None)
        if selected is not None:
            layout = meshparts.read_export(src.p, 0, src.p, {})
            groups = meshparts.pieces(src.p, layout, i)["groups"]
            require(isinstance(selected, list) and selected and all(
                type(k) is int and 0 <= k < len(groups) for k in selected),
                "A selected piece is no longer available.")
            take = np.zeros(s["n_triangles"], dtype=bool)
            for k in set(selected):
                runs = iter(groups[k]["runs"])
                for a, b in zip(runs, runs):
                    take[a:b] = True
            indices = indices.reshape(-1, 3)[take].ravel()
        v, self.indices = np.unique(indices, return_inverse=True)
        self.indices = self.indices.ravel().astype("<u4")
        require(len(v) >= 3 and v.min() >= s["first"] and v.max() < s["first"] + s["n_vertices"])
        self.vertices = v
        self.slot = s["material_index"]
        ref, self.label, _ = src.info["materials"][self.slot]
        require(-len(src.z.imports) <= ref < 0, "This part has no separate material.")
        self.obj = src.z.imports[-ref-1]
        world = preview.World(donor)
        deps = donor.deps(pid)
        origin = world.behind(self.obj, deps)
        require(origin, "The donor material is missing. Install its required material mods first.")
        owner, self.material = origin
        self.required = None
        if isinstance(owner, preview.Mod) and self.material not in donor.chunks:
            self.required = Path(owner.path).stem.split("End-WindowsNoEditor")[0]
        self.spec = preview.material(world, self.obj, deps)
        self.spec["slot"] = self.label
        self.pos = geo["pos"].reshape(-1, 3)[v].astype(float)
        if not hasattr(src, "frames"):
            src.frames = tuple(preview._frames(geo["n"], geo["frames"]))
        self.normal, self.tangent, self.side = (a[v] for a in src.frames)
        self.uv = geo["uv"].reshape(geo["n"], -1, 2)[v]
        anchor = args.get("anchor", "")
        self.fallback = 0
        if anchor:
            require(anchor in target.names, "Choose a joint on the receiving character.")
            bone = target.names.index(anchor)
            self.joints = np.full((len(v), 1), bone, dtype=int)
            self.weights = np.ones((len(v), 1), dtype=np.float32)
            turn = target.view.T @ src.view
            self.pos = self.pos @ turn.T
            self.normal = self.normal @ turn.T
            self.tangent = self.tangent @ turn.T
        else:
            self.fit(s)
        require(np.isfinite(self.pos).all())
        if anchor and not args.get("selection"):
            self.pos += target.bind[bone, :3, 3] - self.center()
        self.pivot = self.center() @ target.view.T / 100

    def center(self):
        return (self.pos.min(0) + self.pos.max(0)) / 2

    def fit(self, section):
        src, dst = self.src, self.target
        if not hasattr(src, "skin"):
            src.skin = preview._weights(src.geo["n"], src.geo["skin"])
        joints, weights = src.skin
        joints, weights = joints[self.vertices], weights[self.vertices]
        joints[weights == 0] = 0
        require(joints.max() < len(section["bones"]) and np.all(weights.sum(1) > 0))
        ids = {n: i for i, n in enumerate(dst.names)}
        mapped, turns = [], []
        for bone in section["bones"]:
            ancestor = int(bone)
            while ancestor >= 0 and src.names[ancestor] not in ids:
                parent = src.parents[ancestor]
                require(parent < ancestor)
                ancestor = parent
            require(ancestor >= 0, "No matching joint. Choose a fixed attachment instead.")
            self.fallback += int(ancestor != bone)
            mapped.append(ids[src.names[ancestor]])
            turns.append(dst.bind[mapped[-1]] @ np.linalg.inv(src.bind[ancestor]))
        self.joints = np.asarray(mapped)[joints]
        self.pos, (self.normal, self.tangent) = pose.skin(
            self.pos, (self.normal, self.tangent), joints, weights, np.asarray(turns)[:, :3, :])
        # Several donor joints can resolve to one parent on the new costume.
        for k in range(1, weights.shape[1]):
            same = self.joints[:, :k] == self.joints[:, k, None]
            rows = np.flatnonzero(same.any(1))
            weights[rows, same[rows].argmax(1)] += weights[rows, k]
            weights[rows, k] = 0
        order = np.argsort(-weights, axis=1)[:, :dst.geo["skin"][0]]
        self.joints = np.take_along_axis(self.joints, order, axis=1)
        self.weights = np.take_along_axis(weights, order, axis=1)
        self.weights /= self.weights.sum(1, keepdims=True)

    def model(self, parts=None):
        parts = parts or [self]
        dst = self.target
        sections = []
        start = offset = 0
        indices = []
        for i, part in enumerate(parts):
            sections.append(dict(start=start, count=len(part.indices), material=i, off=False))
            indices.append(part.indices + offset)
            start += len(part.indices)
            offset += len(part.pos)
        index = np.concatenate(indices)
        def join(key):
            return np.concatenate([getattr(p, key) for p in parts])
        positions, joints, weights = join("pos"), join("joints"), join("weights")
        rig, skin = pose.motion_rig(dst.names, dst.parents, dst.bind, dst.relaxed, dst.view,
                                    joints, weights)
        n = len(positions)
        pos = (positions @ dst.view.T * 0.01).astype("<f4")
        life = pose.life(dst.names, dst.parents, dst.poses)
        values = (life[joints] * weights[:, :, None]).sum(axis=1)
        pose.steady_details(positions, index, values[:, 1])
        alive = np.zeros((n, 4), dtype=np.uint8)
        alive[:, :2] = np.rint(values*255).clip(0, 255)
        normal = np.zeros((n, 4), "<i2")
        tangent = np.zeros((n, 4), np.int8)
        normal[:, :3] = np.rint(join("normal") @ dst.view.T * 32767).clip(-32767, 32767)
        tangent[:, :3] = np.rint(join("tangent") @ dst.view.T * 127).clip(-127, 127)
        tangent[:, 3] = -127 * join("side")
        index = preview._facing_out(pos, normal[:, :3].astype(float)/32767, index)
        sets = {key: np.concatenate([p.uv[:, min(k, p.uv.shape[1]-1)] for p in parts]).astype("<f2")
                for k, key in enumerate(("uv", "uv1", "uv2")) if any(k < p.uv.shape[1] for p in parts)}
        required = ", ".join(sorted({p.required for p in parts if p.required}))
        return preview.pack(dict(vertices=n, rig=rig, pivot=self.pivot.tolist(),
                                 fallback=sum(p.fallback for p in parts), required=required,
                                 low=pos.min(0).tolist(), high=pos.max(0).tolist(),
                                 materials=[p.spec for p in parts], parts=sections),
                            dict(position=pos, normal=normal, tangent=tangent, index=index,
                                 alive=alive, **sets, **skin))

    def buffers(self, transform):
        """Write target-format vertex streams. Transfer transforms are in viewer metres."""
        t = self.target
        g, b, p = t.geo, t.buf, t.p
        require(b["elem"] == 4 and b["uv_elem"] == 4 and not b["full_uv"]
                and not meshfix.detect_dup_verts(p, t.head["sections_at"], len(t.sections))[0],
                "Patch the receiving costume for 1.005 before transplanting.")
        a = np.asarray(transform, dtype=float).reshape(4, 4).T
        linear = a[:3, :3]
        scale = np.linalg.norm(linear[:, 0])
        require(np.isfinite(a).all() and 0.009 <= scale <= 4.001 and np.linalg.det(linear) > 0
                and np.allclose(linear.T @ linear, np.eye(3)*scale**2, atol=1e-6),
                "Check the placement and scale.")
        rotation = t.view.T @ (linear/scale) @ t.view
        pos = self.pos @ rotation.T * scale + a[:3, 3] @ t.view * 100
        require(np.max(np.abs(pos)) < 2000, "Move the part closer to the character.")
        self.placed = pos
        normal = self.normal @ rotation.T
        tangent = self.tangent @ rotation.T
        normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
        tangent -= normal * (normal*tangent).sum(1, keepdims=True)
        tangent, _ = meshfix._fix_degenerate_tangents(normal, tangent)
        tangent /= np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-9)
        frames = shader_decode.encode(normal, tangent, handed_positive=self.side > 0)
        uv = self.uv[:, np.minimum(np.arange(g["sets"]), self.uv.shape[1]-1)]
        n, count = g["n"], g["n"] + len(pos)
        most, wide, skin = g["skin"]
        require(not wide and most in (4, 8, 12))
        valid = self.weights > 0
        bones, ids = np.unique(self.joints[valid], return_inverse=True)
        require(0 < len(bones) <= 256, "This part needs too many joints. Choose a smaller piece.")
        self.bones = bones
        extra = np.zeros((len(pos), most*2), dtype=np.uint8)
        extra[:, :valid.shape[1]][valid] = ids
        ends = np.rint(255*self.weights.cumsum(axis=1)).astype(np.int32)
        extra[:, most:most+valid.shape[1]] = np.diff(ends, axis=1, prepend=0)
        require(np.all(extra[:, most:].sum(1) == 255))
        self.influences = int(valid.sum(1).max())
        at = b["uv_data"] + b["uv_elem"]*b["uv_count"]
        require(struct.unpack_from("<7I", p, at+2) == (0, most, n*most, n, 0, 1, len(skin)))
        tail = at + 30 + len(skin)
        # No variable influence lookup entries. The optional colour stream
        # follows this empty lookup, then an empty skin-weight profile table.
        require(p[tail:tail+14] == bytes.fromhex("0100000000000400000000000000"))
        old = tail+14
        has_color = p[old:old+18] == b"\x01\x00"+u32(4, n, 4, n)
        color = b""
        if has_color:
            end = old+18+4*n
            color = p[old:old+2]+u32(4, count, 4, count)+p[old+18:end]+self.colors()
            old = end
        require(len(p)-old == 10 and p[old:old+4] == bytes(4),
                "This costume has extra vertex data that cannot be extended safely.")
        idx = np.concatenate((g["index"], self.indices+n))
        width = 4 if count > 65535 else b["index_size"]
        size = b["size_at"]
        stream = b"".join((
            p[size+4:size+6], bytes([width]), u32(width, len(idx)), idx.astype(f"<u{width}").tobytes(),
            u32(12, count, 12, count), g["pos"].tobytes(), pos.astype("<f4").tobytes(),
            p[b["full_uv_off"]-10:b["full_uv_off"]-4], u32(count), p[b["full_uv_off"]:b["elem_off"]],
            u32(4, count), g["frames"].tobytes(), frames.astype("<u4").tobytes(),
            u32(4, count*g["sets"]), g["uv"].tobytes(), uv.astype("<f2").tobytes(),
            p[at:at+2], u32(0, most, count*most, count, 0, 1, count*most*2),
            skin.tobytes(), extra.tobytes(), p[tail:tail+14], color, p[old:old+4]))
        return u32(len(stream)) + stream + p[old+4:]

    def colors(self):
        src = self.src
        b, g = src.buf, src.geo
        at = b["uv_data"] + b["uv_elem"]*b["uv_count"] + 30 + len(g["skin"][2]) + 14
        if src.p[at:at+18] == b"\x01\x00"+u32(4, g["n"], 4, g["n"]):
            return np.frombuffer(src.p, "<u4", g["n"], at+18)[self.vertices].tobytes()
        return b"\xff"*4*len(self.pos)

    def append(self, args, obj, dep, deps):
        t = self.target
        stream = self.buffers(args["matrix"])
        h, p, z = t.head, bytearray(t.p), t.z
        slot = t.info["n_materials"]
        require(slot < 1023 and len(t.sections) < 1023)
        replace = int(args.get("replace", -1))
        require(-1 <= replace < len(t.sections))
        at = h["sections_at"]
        for i, s in enumerate(t.sections):
            _, layout = meshfix.parse_section_bounds(p, at, False)
            require(struct.unpack_from("<I", p, at+25)[0] == s["first"])
            if i == replace:
                p[layout["dup_end"]:layout["end"]] = u32(1)
            at = layout["end"]
        # No clothing simulation or duplicated vertex arrays on a new 1.005 section.
        sec = (struct.pack("<2BHIIIB5I", 1, 1, slot, len(t.geo["index"]), len(self.indices)//3,
                           0, 1, 1, 0, t.geo["n"], 0, len(self.bones))
               + self.bones.astype("<u2").tobytes() + u32(len(self.pos), self.influences)
               + b"\xff\xff"+bytes(16)+b"\xff"*4+u32(0))
        active = set(np.frombuffer(p, "<u2", meshfix.u32(p, at), at+4).tolist())
        for bone in self.bones:
            while bone >= 0 and bone not in active:
                active.add(int(bone))
                bone = t.parents[bone]
        required = set(np.frombuffer(p, "<u2", h["n_required_bones"], h["first_level"]+14))
        require(active <= required, "Some of the new joints are missing from this level.")
        p[at:] = sec + u32(len(active)) + np.array(sorted(active), "<u2").tobytes() + stream
        struct.pack_into("<I", p, h["sections_at"]-4, len(t.sections)+1)
        bounds = t.info["bounds"]+2
        box = np.frombuffer(p, "<f4", 6, bounds).astype(float)
        low = np.minimum(box[:3]-box[3:], self.placed.min(0))
        high = np.maximum(box[:3]+box[3:], self.placed.max(0))
        extent = (high-low)/2
        struct.pack_into("<7f", p, bounds, *((high+low)/2), *extent, np.linalg.norm(extent))
        names = list(z.names)
        self.new_name = f"MP_{slot}_{self.label}"
        src_at = self.src.info["bounds"]+34+40*self.slot
        mat = bytearray(self.src.p[src_at:src_at+40])
        extra = [] if obj in z.imports else [obj]
        ref = -(z.imports.index(obj)+1) if not extra else -len(z.imports)-1
        struct.pack_into("<iII", mat, 0, ref, len(names), 0)
        names.append(self.new_name)
        insert = bounds+32+40*slot
        p[insert:insert] = mat
        struct.pack_into("<I", p, bounds+28, slot+1)
        begin, end = z.find_export_payload(skm.SKELETAL_MESH)
        out = bytearray(t.data[:begin]+p+t.data[end:])
        export = next(e for e in z.exports if e["cls"] == skm.SKELETAL_MESH)
        for e in z.exports:
            offset = z.exp_off + e["idx"]*72
            if e is export:
                struct.pack_into("<Q", out, offset+8, len(p))
            elif e["off"] > export["off"]:
                struct.pack_into("<Q", out, offset, e["off"]+len(p)-len(t.p))
        graph = []
        if dep not in deps:
            deps.append(dep)
            graph.append((dep, [(0, 0)]))
        result = pkgedit.rewrite(bytes(out), names=names, extra_imports=extra, extra_graph=graph)
        check = Mesh(result)
        last = check.sections[-1]
        joints, weights = preview._weights(check.geo["n"], check.geo["skin"])
        used = weights[last["first"]:] > 0
        require(check.info["materials"][slot][:2] == (ref, self.new_name)
                and check.z.imports[-ref-1] == obj and len(check.sections) == len(t.sections)+1
                and last["first"] == t.geo["n"] and last["n_vertices"] == len(self.pos)
                and np.all(used.any(1)) and np.array_equal(last["bones"], self.bones)
                and joints[last["first"]:][used].max() < len(self.bones)
                and meshfix._level_spans(check.p, check.head["first_level"], 1)
                and np.array_equal(check.geo["index"][last["base_index"]:], self.indices+t.geo["n"])
                and np.allclose(check.geo["pos"].reshape(-1, 3)[last["first"]:], self.placed, atol=1e-4)
                and (replace < 0 or check.sections[replace]["disabled"]),
                "The transplanted section failed verification.")
        return result


def selection(target, donor, args):
    """Use one rigid pivot for the entire selection, including across material seams."""
    chosen = args.get("selection")
    if chosen is None:
        return [Part(target, donor, args)]
    src = Mesh(donor.package(int(args["source"], 16)))
    require(isinstance(chosen, dict) and 0 < len(chosen) <= len(src.sections)
            and all(key.isdecimal() and str(int(key)) == key for key in chosen),
            "Select at least one part or piece.")
    parts = [Part(target, donor, dict(args, section=i, pieces=pieces), src)
             for i, pieces in sorted(chosen.items(), key=lambda pair: int(pair[0]))]
    center = (np.min([p.pos.min(0) for p in parts], axis=0)
              + np.max([p.pos.max(0) for p in parts], axis=0)) / 2
    anchor = args.get("anchor")
    pivot = target.bind[target.names.index(anchor), :3, 3] if anchor else center
    for p in parts:
        p.pos += pivot - center
        p.pivot = pivot @ target.view.T / 100
    return parts


def attach(mesh, donor, args, root, merged, assets, stack):
    """Clone donor-local material packages. Keep installed shared packs as dependencies."""
    target = Mesh(mesh["data"])
    if args.get("remove"):
        layout = meshparts.read_export(target.p, 0, target.p, {})
        cuts, off = {}, {i for i, s in enumerate(target.sections) if s["disabled"]}
        for key, pieces in args["remove"].items():
            i = int(key)
            require(0 <= i < len(target.sections), "Choose pieces on the receiving model again.")
            if pieces is None:
                off.add(i)
            else:
                found = meshparts.pieces(target.p, layout, i)
                require(isinstance(pieces, list) and all(type(k) is int for k in pieces)
                        and 0 < len(set(pieces)) < len(found["groups"])
                        and min(pieces) >= 0 and max(pieces) < len(found["groups"]),
                        "Choose pieces on the receiving model again.")
                cuts[i] = dict(stamp=found["stamp"], hidden=pieces)
        payload = meshparts.remove_pieces(target.p, layout, cuts)
        payload, _ = meshparts.apply(payload, meshparts.wanted(layout, off))
        start, end = target.z.find_export_payload(skm.SKELETAL_MESH)
        target = Mesh(target.data[:start] + payload + target.data[end:])
    parts = selection(target, donor, args)
    local = {part.material for part in parts if part.material in donor.chunks}
    if local:
        stack.enter_context(donor.reading())
        meta = conheader.store_meta(donor.toc, {})
        flags = conheader.store_flags(donor.toc)
        pending, packages = list(local), {}
        classes = {preview.MATERIAL_INSTANCE: "MaterialInstanceConstant", preview.TEXTURE2D: "Texture2D"}
        while pending:
            pid = pending.pop()
            if pid in packages or pid not in donor.chunks:
                continue
            require(pid in meta and donor.classes[pid] & classes.keys(),
                    "This part requires a custom shader that cannot be copied safely.")
            data = donor.package(pid)
            z = zen.ZenPackage(data)
            packages[pid] = dict(name=donor.names[pid], data=data,
                                 exports=[pkgedit.export_object_path(z, e) for e in z.exports])
            pending.extend(meta[pid][2])
        moves = {pkg["name"].lower(): root+f"Parts/{pid:016x}/"+donor.leaf(pid)
                 for pid, pkg in packages.items()}
        maps = rename.build_maps(packages, moves)
        ids, remap, _ = maps
        require(not set(ids.values()).intersection(merged))
        for pid, pkg in packages.items():
            path = moves[pkg["name"].lower()]
            data = rename.rewrite_package(pkg["data"], pkg["name"], moves, maps)
            exp, bun, deps = meta[pid]
            bulks = []
            for kind in (preview.BULK, preview.OPTIONAL):
                i = donor.bulks.get((pid, kind))
                if i is not None:
                    cid = ids[pid].to_bytes(8, "little") + donor.toc.chunk_ids[i][8:]
                    bulks.append((cid, donor.toc, i))
            merged[ids[pid]] = dict(data=data, name=path, exp=exp, bun=bun, flags=flags.get(pid, 0),
                                    deps=[ids.get(d, d) for d in deps], bulks=bulks)
            for e in zen.ZenPackage(data).exports:
                if e["cls"] in classes:
                    assets.append(dict(object_path=path+"."+e["name"], package_name=path,
                                       package_path=path.rsplit("/", 1)[0], asset_name=e["name"],
                                       class_name=classes[e["cls"]], tags=[]))
    for i, part in enumerate(parts):
        dep, obj = part.material, part.obj
        if dep in local:
            require(obj in remap)
            dep, obj = ids[dep], remap[obj]
        if i:
            part.target = Mesh(mesh["data"])
        mesh["data"] = part.append(args, obj, dep, mesh["deps"])
        # Each append parses the previous package. Do not keep a growing
        # series of intermediate copies alive for large selections.
        part.target = None
