"""Build the spectator, foliage and island GLBs that dress every Lagoon Open venue.

Run with Blender 5.3: blender --background --python tools/blender/build_environment.py -- [crowd] [flora] [islands]

Runtime contract (src/render/crowd.ts and src/render/scenery.ts):
  crowd    UV0.x picks the tint region, UV0.y the animated part. COLOR_0 is baked occlusion, or the
           final colour for the "fixed" region.
  flora    UV0 addresses the canvas-drawn leaf atlas from textures.ts. UV0.x < 0 marks solid bark.
  islands  COLOR_0 is the finished ground colour. Node extras carry canopy and palm placements.
           shore.png maps the sea floor: R is height, G is how turquoise the water above it looks.
"""
import math
import random
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector, noise
from mathutils.bvhtree import BVHTree

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_character as athlete  # noqa: E402

OUTPUT = ROOT / "public/models/env"
TAU, V = math.tau, Vector
sin, cos, pi = math.sin, math.cos, math.pi


def lerp(a, b, t):
    return a + (b - a) * t


def smooth(a, b, x):
    t = min(max((x - a) / (b - a), 0.), 1.)
    return t * t * (3 - 2 * t)


def srgb(h):
    f = lambda c: c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4
    return V(f(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4))


def sphere_dirs(n):
    g = pi * (3 - math.sqrt(5))
    return [V((math.sqrt(1 - z * z) * cos(g * i), math.sqrt(1 - z * z) * sin(g * i), z))
            for i in range(n) for z in (1 - 2 * (i + .5) / n,)]


def bake_ao(verts, faces, normals, reach, rays=40, floor=None):
    """Share of the upper hemisphere each vertex can see, cosine weighted."""
    vs, fs = [V(v) for v in verts], [tuple(f) for f in faces]
    if floor is not None:
        k = len(vs)
        vs += [V((sx * 60, sy * 60, floor)) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        fs.append((k, k + 1, k + 2, k + 3))
    tree, dirs, out = BVHTree.FromPolygons(vs, fs), sphere_dirs(rays), []
    for p, n in zip(verts, normals):
        p, n = V(p), V(n)
        total = open_ = 0.
        for d in dirs:
            w = d.dot(n)
            if w <= .05:
                continue
            total += w
            hit = tree.ray_cast(p + n * reach * .012, d, reach)
            open_ += w if hit[0] is None else w * .75 * (hit[3] / reach) ** 1.4
        out.append(open_ / total if total else 1.)
    return out


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mesh(name, verts, faces, colors=None, uvs=None, normals=None, extras=None):
    """colors and normals are per vertex, uvs per loop."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    if uvs:
        me.uv_layers.new(name="UVMap").uv.foreach_set("vector", [c for uv in uvs for c in uv])
    if colors:
        attr = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
        attr.data.foreach_set("color", [c for col in colors for c in (*col, 1.)])
        me.color_attributes.active_color = attr
        me.color_attributes.render_color_index = 0
    me.update()
    if normals:
        me.normals_split_custom_set_from_vertices([tuple(n) for n in normals])
    ob = bpy.data.objects.new(name, me)
    for k, v in (extras or {}).items():
        ob[k] = v
    bpy.context.scene.collection.objects.link(ob)
    return ob


def export(objs, name):
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = objs[0]
    path = OUTPUT / (name + ".glb")
    bpy.ops.export_scene.gltf(
        filepath=str(path), export_format="GLB", export_yup=True, use_selection=True, export_apply=True,
        export_materials="NONE", export_vertex_color="ACTIVE", export_extras=True, export_animations=False)
    tris = {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objs}
    print(f"[GLB] {path.name}: {path.stat().st_size / 1024:.0f} KB {tris}")


# ---------------------------------------------------------------- spectators
SKIN, SHIRT, PANTS, HAIR, FIXED, HAT = range(6)
BODY, HEAD, ARM_R, ARM_L = range(4)
REGION = {"Skin": SKIN, "Shirt": SHIRT, "Stripe": SHIRT, "Shorts": PANTS, "Hair": HAIR, "Accent": HAT}
FIXED_COLOR = {"Shoe": "f1efe8", "Sole": "a9764f", "Sock": "ece8dc", "Band": "f4ead2", "EyeWhite": "fbf8ef",
               "Pupil": "1d1a20", "Mouth": "8a4038"}
SEAT_LIFT = .125


def shape(sections=(), ovals=(), n=10):
    part = athlete.Part()
    for rows, mat in sections:
        part.sections(rows, mat, n)
    for center, radii, mat, k, lat in ovals:
        part.oval(center, radii, mat, k, lat)
    return part


def simple_eyes():
    face = athlete.Part()
    for s in (-1, 1):
        x, z = s * .060, .121
        y = athlete.face_y(x, z)
        face.oval((x, y + .002, z), (.030, .011, .026), "EyeWhite", 8, 4)
        face.oval((x - s * .003, y - .0065, z - .001), (.0165, .0072, .0205), "Pupil", 8, 4)
        brow = [(s * bx, athlete.face_y(s * bx, bz) - .003, bz) for bx, bz in ((.030, .160), (.062, .170), (.096, .158))]
        face.sweep(brow, [.003, .0065, .002], [.003, .004, .002], "Hair", sides=4, normals=[(0, -1, 0)] * 3)
    smile = [(mx, athlete.face_y(mx, mz) - .002, mz) for mx, mz in ((-.040, .054), (-.018, .042), (.018, .042), (.040, .054))]
    face.sweep(smile, [.002, .007, .007, .002], [.002, .003, .003, .002], "Mouth", sides=5, normals=[(0, -1, 0)] * 4)
    return face


def sun_hat():
    hat = athlete.Part()
    hat.sections([(.176, .285, .275, 0, .006), (.186, .292, .282, 0, .006), (.200, .205, .195, 0, .006), (.206, .168, .156, 0, .006),
                  (.232, .164, .152, 0, .006), (.236, .160, .149, 0, .006), (.285, .148, .138, 0, .008), (.322, .108, .100, 0, .010),
                  (.334, .040, .038, 0, .010)], ["Accent", "Accent", "Accent", "Shorts", "Accent", "Accent", "Accent", "Accent"], 18)
    return hat


def low_head(long_hair=False, hat=False):
    head = shape([([(.0, .060, .058, 0, -.020), (.060, .138, .120, 0, -.006), (.130, .158, .142, 0, .002), (.215, .140, .130, 0, .008),
                    (.272, .055, .055, 0, .014)], "Skin")], n=7)
    for s in (-1, 1):
        head.oval((s * .058, -.140, .122), (.021, .012, .026), "Pupil", 4, 3)
    hair = [(.150, .150, .100, 0, .046), (.200, .168, .150, 0, .014), (.262, .128, .122, 0, .012), (.302, .040, .040, 0, .012)]
    if long_hair:
        hair = [(-.020, .118, .058, 0, .082), (.080, .160, .082, 0, .068)] + hair[1:]
    if hat:
        head.sections([(.186, .270, .262, 0, .006), (.200, .180, .170, 0, .006), (.290, .140, .130, 0, .008), (.325, .050, .048, 0, .010)], "Accent", 8)
        hair = hair[:1] + [(.190, .160, .140, 0, .02)] if not long_hair else hair[:2] + [(.190, .160, .140, 0, .02)]
    head.sections(hair, "Hair", 7)
    return head


def seated(high, hair, thin=1.):
    """Returns [(object, part)] posed on a bench whose top is z = 0."""
    piv = {name: athlete.empty(name) for name in athlete.PIVOTS}
    for name, (parent, loc) in athlete.PIVOTS.items():
        piv[name].parent = piv[parent] if parent else None
        piv[name].location = loc
    rot = lambda name, x, y=0, z=0: setattr(piv[name], "rotation_euler", (x, y, z))
    piv["Pelvis"].location = (0, 0, SEAT_LIFT)
    rot("Pelvis", -.06), rot("Chest", .12), rot("Head", -.05)
    out = []

    def add(part, parent, owner, ratio=1.):
        ratio *= thin
        ob = part.object(parent + str(len(out)), piv[parent])
        if ratio < 1:
            mod = ob.modifiers.new("Lod", "DECIMATE")
            mod.ratio = ratio
        out.append((ob, owner))

    if high:
        add(athlete.make_pelvis(), "Pelvis", BODY, .28)
        add(athlete.make_jersey(), "Chest", BODY, .24)
        add(athlete.make_portrait(), "Head", HEAD, .24)
        add(simple_eyes(), "Head", HEAD)
        for part, ratio in hair():
            add(part, "Head", HEAD, ratio)
    else:
        add(shape([([(-.10, .100, .085), (0, .168, .116), (.12, .155, .104)], "Shorts")], n=6), "Pelvis", BODY)
        add(shape([([(-.05, .165, .108), (.10, .152, .104), (.28, .190, .126), (.372, .120, .085), (.40, .062, .060)], "Shirt"),
                    ([(.38, .055, .052), (.47, .055, .050)], "Skin")], n=7), "Chest", BODY)
        add(low_head(*hair), "Head", HEAD)
    for side, s in (("L", 1), ("R", -1)):
        spread = s * .10
        rot("Thigh_" + side, -1.50, 0, spread), rot("Shin_" + side, 1.62)
        rot("UpperArm_" + side, -.52, -s * .10), rot("Forearm_" + side, -.95, 0, -s * .22)
        arm = ARM_L if s > 0 else ARM_R
        if high:
            add(athlete.make_thigh(s), "Thigh_" + side, BODY, .20)
            add(athlete.make_shin(s), "Shin_" + side, BODY, .10)
            add(athlete.make_upper_arm(s), "UpperArm_" + side, arm, .22)
            add(shape([([(-.25, .028, .028), (-.13, .040, .043), (-.03, .047, .048), (.03, .028, .028)], "Skin")], n=7), "Forearm_" + side, arm)
            add(shape(ovals=[((s * .006, -.010, -.004), (.036, .034, .044), "Skin", 7, 4)]), "Hand_" + side, arm)
        else:
            add(shape([([(-.44, .050, .055), (-.18, .078, .084), (.03, .072, .080)], "Shorts")], n=5), "Thigh_" + side, BODY)
            add(shape([([(-.42, .050, .090, 0, -.03), (-.34, .045, .055), (.02, .050, .052)], "Skin")], n=4), "Shin_" + side, BODY)
            add(shape([([(-.27, .046, .048), (-.13, .066, .068), (.05, .050, .055)], "Shirt")], n=5), "UpperArm_" + side, arm)
            add(shape([([(-.31, .034, .036), (-.03, .046, .048)], "Skin")], n=4), "Forearm_" + side, arm)
    return out, piv


def fuse(name, posed, reach=.55, rays=48):
    """Join the posed parts, bake occlusion and write the region and part ids into UV0."""
    deps = bpy.context.evaluated_depsgraph_get()
    verts, faces, normals, tags = [], [], [], []
    for ob, owner in posed:
        ev = ob.evaluated_get(deps)
        me, mw = ev.to_mesh(), ev.matrix_world
        nm, base = mw.to_3x3().inverted().transposed(), len(verts)
        verts += [mw @ v.co for v in me.vertices]
        normals += [(nm @ v.normal).normalized() for v in me.vertices]
        for p in me.polygons:
            faces.append([base + i for i in p.vertices])
            tags.append((me.materials[p.material_index].name.replace("Mat_", "").split(".")[0], owner))
        ev.to_mesh_clear()
    ao = bake_ao(verts, faces, normals, reach, rays, floor=-.005)
    # A vertex shared by two finishes needs one copy per finish, because its colour differs.
    copies, vs, ns, cs, fs, uv = {}, [], [], [], [], []
    for face, (mat, owner) in zip(faces, tags):
        region, out = REGION.get(mat, FIXED), []
        for i in face:
            key = (i, mat, owner)
            if key not in copies:
                copies[key] = len(vs)
                shade = .30 + .70 * ao[i]
                tone = srgb(FIXED_COLOR[mat]) if region == FIXED else V((1, 1, 1)) * (1.18 if mat == "Stripe" else 1.)
                vs.append(verts[i]), ns.append(normals[i]), cs.append(tone * shade)
            out.append(copies[key])
            uv.append(((region + .5) / 8, (owner + .5) / 4))
        fs.append(out)
    return make_mesh(name, vs, fs, cs, uv, ns)


def build_crowd():
    a = athlete
    high = {
        "Fan_Hi_Classic": lambda: [(a.make_classic(), .16)],
        "Fan_Hi_Pony": lambda: [(a.make_ponytail(), .16)],
        "Fan_Hi_Bob": lambda: [(a.make_bob(), .15)],
        "Fan_Hi_Curly": lambda: [(a.make_curly(), .12)],
        "Fan_Hi_Cap": lambda: [(a.make_classic(), .07), (a.make_cap(), .14)],
        "Fan_Hi_SunHat": lambda: [(a.make_bob(), .09), (sun_hat(), 1.)],
    }
    low = {"Fan_Lo_Short": (False, False), "Fan_Lo_Long": (True, False), "Fan_Lo_Hat": (False, True)}
    low.update({name.replace("_Lo_", "_Far_"): look for name, look in low.items()})
    a.clear_scene()
    final = []
    for name, hair in [*high.items(), *low.items()]:
        posed, piv = seated(name in high, hair, .34 if "_Far_" in name else .72 if "_Lo_" in name else 1.)
        bpy.context.view_layer.update()
        final.append(fuse(name, posed))
        for ob in [o for o, _ in posed] + list(piv.values()):
            bpy.data.objects.remove(ob, do_unlink=True)
    export(final, "crowd")


# ------------------------------------------------------------------- foliage
class Leafage:
    """Bark tubes, dark cores and leaf cards with sphere-transferred normals, in one mesh."""
    ATLAS = {"leaf": (.0, .5, .5, 1.), "frond": (.5, .5, 1., 1.), "grass": (.0, .0, .5, .5),
             "lavender": (.5, .0, .75, .5), "bloom": (.75, .0, 1., .5)}

    def __init__(self, seed):
        self.v, self.f, self.n, self.c, self.uv = [], [], [], [], []
        self.rng = random.Random(seed)

    def tube(self, pts, radii, col, sides=7):
        base, pts = len(self.v), [V(p) for p in pts]
        for i, (p, r) in enumerate(zip(pts, radii)):
            t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
            u = t.orthogonal().normalized() if i == 0 else (u - t * u.dot(t)).normalized()
            w = t.cross(u)
            for k in range(sides):
                d = u * cos(TAU * k / sides) + w * sin(TAU * k / sides)
                self.v.append(p + d * r), self.n.append(d)
                self.c.append(col * self.rng.uniform(.8, 1.15) * lerp(.62, 1., min(1., i / 2)))
        for i in range(len(pts) - 1):
            for k in range(sides):
                a, b = base + i * sides + k, base + i * sides + (k + 1) % sides
                self.f.append((a, b, b + sides, a + sides))
                self.uv += [(-1., 0.)] * 4

    def core(self, center, radii, col, seg=8, lat=5):
        base, center = len(self.v), V(center)
        for j in range(lat + 1):
            for k in range(seg):
                th, ph = pi * j / lat, TAU * k / seg
                d = V((sin(th) * cos(ph), sin(th) * sin(ph), cos(th)))
                wob = 1 + .16 * noise.noise(d * 2.3 + center)
                self.v.append(center + V((d.x * radii[0], d.y * radii[1], d.z * radii[2])) * wob)
                self.n.append(d), self.c.append(col * (.72 + .28 * d.z))
        for j in range(lat):
            for k in range(seg):
                a, b = base + j * seg + k, base + j * seg + (k + 1) % seg
                self.f.append((a, a + seg, b + seg, b))
                self.uv += [(-1., 0.)] * 4

    def card(self, p, right, up, w, h, cell, normal_from, col, flip=False):
        """A quad centred on p. Its normals point away from normal_from, so a clump shades as one volume."""
        u0, v0, u1, v1 = self.ATLAS[cell]
        if flip:
            u0, u1 = u1, u0
        base = len(self.v)
        for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            q = V(p) + right * (w * .5 * su) + up * (h * .5 * sv)
            self.v.append(q), self.n.append((q - V(normal_from)).normalized()), self.c.append(col)
        self.f.append((base, base + 1, base + 2, base + 3))
        self.uv += [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]

    def clump(self, center, radii, count, size, tone, crown=None, low=-.35):
        """Leaf cards scattered over the upper part of an ellipsoid."""
        center, r = V(center), self.rng
        crown = V(crown) if crown else center
        for d in sphere_dirs(int(count * 2 / (1 - low))):
            if d.z < low:
                continue
            d = (d + V((r.uniform(-.25, .25), r.uniform(-.25, .25), r.uniform(-.25, .25)))).normalized()
            p = center + V((d.x * radii[0], d.y * radii[1], d.z * radii[2])) * r.uniform(.80, 1.02)
            facing = (d + V((r.uniform(-.5, .5), r.uniform(-.5, .5), r.uniform(-.2, .6)))).normalized()
            right = facing.cross(V((0, 0, 1)) if abs(facing.z) < .95 else V((1, 0, 0))).normalized()
            right = (Matrix.Rotation(r.uniform(0, TAU), 3, facing) @ right).normalized()
            s = size * r.uniform(.78, 1.22)
            light = lerp(.50, 1.06, smooth(-.5, .9, d.z)) * r.uniform(.86, 1.12)
            warm = V((1 + r.uniform(-.06, .14), 1., 1 + r.uniform(-.15, .05)))
            col = V((tone[0] * warm[0], tone[1] * warm[1], tone[2] * warm[2])) * light
            self.card(p, right, facing.cross(right), s, s, "leaf", center.lerp(crown, .45) - V((0, 0, radii[2] * .35)), col, r.random() < .5)

    def mesh(self, name):
        return make_mesh(name, self.v, self.f, self.c, self.uv, self.n)


BARK, DARK_LEAF, WHITE = srgb("8a6f55"), srgb("24421f"), V((1, 1, 1))


def tree(name, seed, height, spread, lobes):
    g = Leafage(seed)
    r = g.rng
    lean = V((r.uniform(-.25, .25), r.uniform(-.25, .25), 0))
    fork = V((0, 0, height * .40)) + lean
    g.tube([(0, 0, -.1), (0, 0, .28), V((0, 0, height * .2)) + lean * .5, fork], [.42, .27, .215, .19], BARK, 8)
    crown = V((0, 0, height * .70)) + lean
    for k in range(lobes):
        a = TAU * k / max(1, lobes - 1) + r.uniform(-.3, .3)
        top = k == lobes - 1
        out = 0 if top else spread * r.uniform(.50, .62)
        c = V((cos(a) * out, sin(a) * out, height * (.82 if top else r.uniform(.60, .72)))) + lean
        rad = spread * (.56 if top else r.uniform(.44, .54))
        g.tube([fork - V((0, 0, .2)), fork.lerp(c, .5) + V((0, 0, .15)), c], [.13, .085, .04], BARK, 5)
        g.core(c + V((0, 0, rad * .10)), (rad * .66, rad * .66, rad * .50), srgb("34582b"))
        g.clump(c, (rad, rad, rad * .80), 42, rad * 1.02, WHITE, crown, low=-.75)
    return g.mesh(name)


def bush(name, seed, w, h, count=30):
    g = Leafage(seed)
    g.core((0, 0, h * .42), (w * .42, w * .42, h * .44), DARK_LEAF)
    g.clump((0, 0, h * .42), (w * .5, w * .5, h * .54), count, w * .58, WHITE, low=-.55)
    return g.mesh(name)


def hedge(name, seed):
    """One metre of clipped hedge along X, half a metre deep, one metre tall."""
    g = Leafage(seed)
    r = g.rng
    base = len(g.v)
    for x in (-.5, .5):
        for y, z in ((-.2, 0), (.2, 0), (.2, .93), (-.2, .93)):
            g.v.append(V((x, y, z))), g.n.append(V((0, y * 2.5, .5)).normalized()), g.c.append(srgb("3f6a30") * (.6 + .4 * z))
    for a, b, c, d in ((3, 2, 6, 7), (0, 3, 7, 4), (2, 1, 5, 6)):
        g.f.append((base + a, base + b, base + c, base + d))
        g.uv += [(-1., 0.)] * 4
    for face in ("front", "back", "top"):
        for i in range(4 if face == "top" else 3):
            for j in range(1 if face == "top" else 4):
                s, x = r.uniform(.50, .74), -.375 + i * .25 if face == "top" else -.33 + (i + .5 * (j % 2) - .25) * .33 + r.uniform(-.13, .13)
                if face == "top":
                    p, n = V((x, r.uniform(-.06, .06), .955)), V((0, 0, 1))
                else:
                    sy = -1 if face == "front" else 1
                    p, n = V((x, sy * r.uniform(.19, .25), .14 + j * .245 + r.uniform(-.07, .07))), V((0, sy, 0))
                tilt = (n + V((r.uniform(-.3, .3), r.uniform(-.3, .3), r.uniform(-.1, .3)))).normalized()
                right = tilt.cross(V((0, 0, 1)) if abs(tilt.z) < .9 else V((0, 1, 0))).normalized()
                right = Matrix.Rotation(r.uniform(0, TAU), 3, tilt) @ right
                g.card(p, right, tilt.cross(right), s, s, "leaf", p - n * .8 - V((0, 0, .25)), WHITE * lerp(.62, 1.05, p.z) * r.uniform(.9, 1.1))
    return g.mesh(name)


def tuft(name, seed, cell, w, h, cards, spread):
    g = Leafage(seed)
    for i in range(cards):
        a = pi * i / cards + g.rng.uniform(-.2, .2)
        right = V((cos(a), sin(a), 0))
        off = V((g.rng.uniform(-spread, spread), g.rng.uniform(-spread, spread), 0))
        k = g.rng.uniform(.85, 1.15)
        g.card(off + V((0, 0, h * k * .5)), right, V((0, 0, 1)), w * k, h * k, cell, off - V((0, 0, h * 1.2)), WHITE * g.rng.uniform(.88, 1.1), i % 2 == 1)
    return g.mesh(name)


def far_palm(name, seed, bend, fronds=13, height=5.6):
    g = Leafage(seed)
    r = g.rng
    stem = [V((bend * (t ** 1.8), 0, height * t)) for t in [i / 7 for i in range(8)]]
    g.tube([stem[0] - V((0, 0, .5))] + stem[1:], [lerp(.23, .095, i / 7) + (.07 if i == 0 else 0) for i in range(8)], srgb("8d7760"), 7)
    top = stem[-1]
    g.core(top - V((0, 0, .06)), (.21, .21, .20), srgb("6d5a34"), 6, 4)
    u0, v0, u1, v1 = g.ATLAS["frond"]
    for k in range(fronds):
        upper = k % 2
        yaw = TAU * k / fronds + r.uniform(-.16, .16)
        length, rise = r.uniform(2.5, 3.0) * (.92 if upper else 1), (r.uniform(1.5, 1.9) if upper else r.uniform(.55, .95))
        fall, width = (r.uniform(1.7, 2.2) if upper else r.uniform(2.1, 2.7)), r.uniform(.62, .74)
        fwd, side, steps, base = V((cos(yaw), sin(yaw), 0)), V((-sin(yaw), cos(yaw), 0)), 6, len(g.v)
        tone = V((1 + r.uniform(-.08, .18), 1, 1 + r.uniform(-.2, 0))) * r.uniform(.86, 1.1)
        for i in range(steps + 1):
            t = i / steps
            mid = top + fwd * (length * (t - .10 * t * t)) + V((0, 0, .06 + rise * t - fall * t * t))
            slope = (fwd * length + V((0, 0, rise - 2 * fall * t))).normalized()
            up = side.cross(slope) * -1
            up = up if up.z > 0 else -up
            for s in (-1, 0, 1):
                g.v.append(mid + side * (s * width) - up * (abs(s) * width * (.42 + .25 * t)))
                g.n.append((up + side * (s * .45) + V((0, 0, .35))).normalized())
                g.c.append(tone * lerp(.55, 1.08, smooth(0, .45, t)))
        for i in range(steps):
            for s in range(2):
                a = base + i * 3 + s
                g.f.append((a, a + 1, a + 4, a + 3))
                ua, ub = lerp(u0 + .004, u1 - .004, i / steps), lerp(u0 + .004, u1 - .004, (i + 1) / steps)
                va, vb = lerp(v0, v1, s / 2), lerp(v0, v1, (s + 1) / 2)
                g.uv += [(ua, va), (ua, vb), (ub, vb), (ub, va)]
    return g.mesh(name)


def canopy(name, seed):
    """A unit-radius jungle crown for the distant islands."""
    g = Leafage(seed)
    g.core((0, 0, .1), (.86, .86, .66), srgb("2c5227"), 8, 5)
    g.clump((0, 0, .1), (1., 1., .82), 24, .95, WHITE, low=-.2)
    return g.mesh(name)


def dolphin(name):
    """2.3 m long, nose along -Y so it swims towards +Z in three.js."""
    back, belly = srgb("4d6d86"), srgb("e6edf0")
    rows = [(-1.22, -.05, .012, .010), (-1.16, -.05, .036, .028), (-1.02, -.04, .050, .042), (-.94, -.005, .105, .110), (-.80, .02, .155, .170), (-.55, .02, .200, .220),
            (-.20, .01, .225, .250), (.15, .00, .200, .225), (.50, .00, .135, .165), (.80, .01, .075, .105), (1.00, .02, .040, .062), (1.10, .02, .018, .030)]
    v, f, n, c, k = [], [], [], [], 14
    for y, z, rx, rz in rows:
        for i in range(k):
            a = TAU * i / k
            d = V((sin(a), 0, cos(a)))
            v.append(V((d.x * rx, y, z + d.z * rz))), n.append(d)
            c.append(back.lerp(belly, smooth(.05, -.45, d.z + .12 * sin(y * 4))))
    for j in range(len(rows) - 1):
        for i in range(k):
            a, b = j * k + i, j * k + (i + 1) % k
            f.append((a, a + k, b + k, b))
    f += [tuple(range(k))[::-1], tuple(range((len(rows) - 1) * k, len(rows) * k))]

    def fin(root, tip, chord, sweep, up):
        root, tip, up, base = V(root), V(tip), V(up), len(v)
        ch = V((0, chord, 0))
        for p, w in ((root - ch * .5, 0), (root, .028), (root + ch * .5, 0), (tip + V((0, sweep, 0)), 0)):
            for s in (1, -1):
                v.append(p + up * w * s), n.append(up * s), c.append(back * .85)
        for a, b in ((0, 1), (1, 2)):
            f.append((base + a * 2, base + b * 2, base + 6)), f.append((base + b * 2 + 1, base + a * 2 + 1, base + 7))
    fin((0, .02, .22), (0, .16, .50), .36, .14, (1, 0, 0))
    for s in (-1, 1):
        fin((s * .15, -.52, -.10), (s * .52, -.34, -.26), .26, .10, (s * .3, 0, .95))
        fin((s * .01, 1.04, .02), (s * .36, 1.20, .02), .24, .10, (0, 0, 1))
        for x, y, z, r in ((s * .147, -.80, .055, .017),):
            base = len(v)
            for d in ((0, 0, 1), (0, 1, 0), (0, 0, -1), (0, -1, 0), (s, 0, 0)):
                v.append(V((x, y, z)) + V(d) * r), n.append(V((s, 0, 0))), c.append(V((.01, .01, .015)))
            f.extend((base + i, base + (i + 1) % 4, base + 4) if s < 0 else (base + (i + 1) % 4, base + i, base + 4) for i in range(4))
    return make_mesh(name, v, f, c, None, n)


def balloon(name):
    """Unit hot-air balloon: envelope radius 1, basket hanging below. White gores take the instance colour."""
    v, f, n, c, k = [], [], [], [], 24
    prof = [(.10, -1.42), (.20, -1.36), (.42, -1.02), (.68, -.62), (.90, -.18), (1.0, .24), (.95, .58), (.76, .86), (.45, 1.04), (.16, 1.11), (.0, 1.12)]
    for i in range(k):  # one strip per gore, so the colour changes along a seam
        base, stripe = len(v), V((1, 1, 1)) if i % 4 < 2 else srgb("fff3dc") * (1.0 if i % 4 == 2 else .9)
        for r, z in prof:
            for a in (TAU * i / k, TAU * (i + .5) / k, TAU * (i + 1) / k):
                puff = 1.035 if a == TAU * (i + .5) / k else 1.
                v.append(V((cos(a) * r * puff, sin(a) * r * puff, z)))
                n.append(V((cos(a) * max(r, .2), sin(a) * max(r, .2), z * .9)).normalized())
                c.append((srgb("f2c14e") if .1 < z < .5 and i % 4 >= 2 else stripe) * (.86 if puff == 1 else 1.))
        for j in range(len(prof) - 1):
            for q in (0, 1):
                a = base + j * 3 + q
                f.append((a, a + 1, a + 4, a + 3))
    s = Solid(3)
    s.frustum((0, 0), 0, (.13, .13), (.16, .16), -1.95, -1.72, srgb("8a5a30"))
    for x in (-1, 1):
        for y in (-1, 1):
            s.frustum((x * .14, y * .14), 0, (.007, .007), (.007, .007), -1.75, -1.36, srgb("4a3826"))
    base = len(v)
    return make_mesh(name, v + s.v, f + [tuple(base + i for i in q) for q in s.f], c + s.c, None, n + s.n)


def build_flora():
    clear()
    export([
        tree("Tree_A", 11, 8.4, 3.5, 7), tree("Tree_B", 29, 9.4, 3.1, 7), bush("Bush", 5, 1.0, .8), hedge("Hedge", 8),
        tuft("Grass", 3, "grass", .85, 1.05, 4, .05), tuft("Lavender", 4, "lavender", .55, .72, 4, .07),
        tuft("Bloom", 6, "bloom", .42, .46, 4, .07), canopy("Canopy", 17),
        dolphin("Dolphin"), balloon("Balloon"),
        far_palm("Palm_A", 21, .95), far_palm("Palm_B", 22, 1.9, 12, 6.2), far_palm("Palm_C", 23, .35, 14, 4.9),
    ], "flora")


# ------------------------------------------------------------------- islands
# name, x, z (three.js world), radius x, height, radius z, ruggedness, canopy count, palms
ISLANDS = [
    ("Isle_West", -58, 92, 27, 15.0, 19, 1.0, 62, 6), ("Isle_Mid", -22, 112, 17, 8.0, 12, .75, 34, 5),
    ("Isle_Light", 48, 98, 23, 11.5, 17, .9, 46, 5), ("Isle_East", 84, 74, 19, 9.0, 15, .8, 38, 5),
    ("Isle_FarWest", -90, 54, 21, 10.5, 16, 1.0, 40, 5), ("Isle_Peak", 8, 176, 58, 34.0, 26, 1.3, 90, 0),
    ("Isle_SouthWest", -74, -46, 24, 11.5, 18, .9, 44, 6), ("Isle_SouthEast", 70, -62, 22, 9.0, 17, .8, 40, 6),
    ("Stack_A", 24, 128, 4.2, 10.0, 3.6, 2.2, 3, 0), ("Stack_B", 31, 133, 2.8, 6.2, 2.6, 2.2, 1, 0), ("Stack_C", -108, 88, 5.0, 12.5, 4.4, 2.2, 4, 0),
]
SAND_DRY, SAND_WET, SHALLOW = srgb("ecd9ad"), srgb("b99c70"), srgb("7f9d86")
ROCK_A, ROCK_B, ROCK_C = srgb("8f8577"), srgb("6d6459"), srgb("aa9a83")
GRASS_A, GRASS_B, MOSS = srgb("6f9a42"), srgb("4c7a34"), srgb("3f6330")
WATER_Y = -1.5


def island(spec, seed):
    name, cx, cz, rx, top, rz, rough, crowns, palms = spec
    rng, off, stack = random.Random(seed), V((seed * 13.7, seed * 5.1, 3.3)), name.startswith("Stack")
    lighthouse = name == "Isle_Light"

    def height(x, y):
        a = math.atan2(y / rz, x / rx)
        coast = 1 + .20 * noise.noise(V((cos(a) * 1.5, sin(a) * 1.5, 0)) + off) + .07 * noise.noise(V((cos(a) * 4, sin(a) * 4, 2)) + off)
        rho = math.hypot(x / rx, y / rz) / coast
        p = V((x, y, 0)) / max(9., rx * .55) + off
        if stack:
            col = smooth(1.02, .66, rho)
            z = -3.2 + (top + 3.2) * col * (.82 + .22 * noise.noise(p * 3)) - 1.2 * smooth(.2, .7, rho) * col
        else:
            beach = lerp(-3.0, .55, smooth(1.16, .84, rho))
            ridge = noise.ridged_multi_fractal(p * 1.25, .9, 2.1, 5, 1., 2.) * .42
            hill = (1 - smooth(.02, .84, rho)) ** 1.05 * (.50 + .55 * ridge + .30 * noise.noise(p * 1.7))
            z = beach + top * max(0., hill)
        layer = 2.3 if top < 20 else 4.4
        k = (z + .8 * noise.noise(p * 3.1)) / layer
        step = (math.floor(k) + smooth(.45, .98, k - math.floor(k))) * layer
        z = lerp(z, step, .55 * rough / (1 + rough) * 2 * smooth(.8, 2.6, z) * .8)
        if z > .4:
            z += .55 * rough * noise.fractal(V((x, y, z)) * .55 + off, .8, 2.1, 4)
        if lighthouse:
            z = lerp(z, 7.55, smooth(7.2, 3.6, math.hypot(x, y)))
        return z, rho

    segs, rings = (28, 13) if stack else (92, 38) if rx < 40 else (112, 34)
    verts, faces = [], []
    for j in range(rings + 1):
        for i in range(segs):
            t, a = (j / rings) ** .86 * 1.22, TAU * i / segs + .02 * j
            x, y = cos(a) * rx * t, sin(a) * rz * t
            z, _ = height(x, y)
            if stack and 0 < j < rings:
                bulge = 1 + .13 * noise.noise(V((cos(a) * 2, sin(a) * 2, z * .45)) + off)
                x, y = x * bulge, y * bulge
            verts.append(V((x, y, z)))
    for j in range(rings):
        for i in range(segs):
            a, b = j * segs + i, j * segs + (i + 1) % segs
            faces += [(a, a + segs, b + segs), (a, b + segs, b)] if (i + j) & 1 else [(a, a + segs, b), (b, a + segs, b + segs)]
    normals = [V((0, 0, 0)) for _ in verts]
    for f in faces:
        n = (verts[f[1]] - verts[f[0]]).cross(verts[f[2]] - verts[f[0]])
        for i in f:
            normals[i] += n
    normals = [n.normalized() if n.length > 1e-9 else V((0, 0, 1)) for n in normals]
    if sum(n.z for n in normals) < 0:
        faces, normals = [f[::-1] for f in faces], [-n for n in normals]
    ground = BVHTree.FromPolygons(verts, faces)

    def drop(x, y):
        hit = ground.ray_cast(V((x, y, 90)), V((0, 0, -1)))
        return (hit[0], hit[1]) if hit[0] else (None, None)

    placed, canopy_out, palm_out = [], [], []
    tries = 0
    while len(canopy_out) < crowns * 5 and tries < crowns * 60:
        tries += 1
        t, a = math.sqrt(rng.random()) * .80, rng.uniform(0, TAU)
        p, n = drop(cos(a) * rx * t, sin(a) * rz * t)
        if p is None or p.z < 1.5 or n.z < .52 or (lighthouse and math.hypot(p.x, p.y) < 7.5):
            continue
        if noise.noise(p * .11 + off) < -.24:
            continue
        s = rng.uniform(1.25, 2.4) * (1.9 if rx > 40 else .55 if stack else 1.)
        if any((p - q).length < (s + r) * .52 for q, r in placed):
            continue
        placed.append((p, s))
        canopy_out += [round(cx + p.x, 2), round(p.z + s * .16, 2), round(cz - p.y, 2), round(s, 2), round(rng.random(), 2)]
    tries = 0
    while len(palm_out) < palms * 5 and tries < 900:
        tries += 1
        a, t = rng.uniform(0, TAU), rng.uniform(.62, .94)
        p, n = drop(cos(a) * rx * t, sin(a) * rz * t)
        if p is None or not -.9 < p.z < 2.6 or n.z < .8 or any((p - q).length < 2.2 for q, _ in placed):
            continue
        s = rng.uniform(1.0, 1.55)
        placed.append((p, .6))
        palm_out += [round(cx + p.x, 2), round(p.z, 2), round(cz - p.y, 2), round(s, 2), round(rng.random(), 2)]

    ao = bake_ao(verts, faces, normals, max(4., rx * .22), 28)
    colors = []
    for p, n, o in zip(verts, normals, ao):
        q = p * .32 + off
        fine, broad = noise.noise(p * 1.4 + off), noise.noise(p * .16 + off)
        strata = .5 + .5 * sin(p.z * 3.3 + 2.2 * noise.noise(q))
        rock = ROCK_B.lerp(ROCK_A, strata).lerp(ROCK_C, max(0, fine) * .6)
        grass = GRASS_B.lerp(GRASS_A, .5 + .5 * broad + .3 * fine).lerp(MOSS, smooth(.1, .6, noise.noise(q * .7)))
        sand = SAND_WET.lerp(SAND_DRY, smooth(WATER_Y + .15, WATER_Y + .9, p.z + .25 * fine))
        col = rock.lerp(grass, smooth(.60, .78, n.z + .10 * fine) * (0 if stack and p.z < top * .55 else 1))
        if not stack:
            col = sand.lerp(col, smooth(.35, 1.25, p.z + .55 * fine) if n.z > .5 else smooth(-1.2, -.4, p.z))
        else:
            col = col.lerp(ROCK_B * .55, smooth(WATER_Y + 1.1, WATER_Y + .2, p.z))
        for c, s in placed:
            if s > .7:
                d = math.hypot(p.x - c.x, p.y - c.y)
                if d < s * 1.25 and abs(p.z - c.z) < 2.5:
                    col = col.lerp(MOSS * .45, .75 * smooth(s * 1.25, s * .5, d))
        if p.z < WATER_Y:
            col = SAND_WET.lerp(SHALLOW, smooth(WATER_Y, WATER_Y - 1.2, p.z))
        colors.append(col * lerp(.42, 1.06, o) * (1 + .12 * fine))
    world = [V((cx + p.x, -cz + p.y, p.z)) for p in verts]
    return make_mesh(name, world, faces, colors, None, normals, {"canopy": canopy_out, "palms": palm_out})


class Solid:
    """Flat-shaded timber and thatch in three.js world axes (x right, y up, z away)."""

    def __init__(self, seed):
        self.v, self.f, self.n, self.c, self.rng = [], [], [], [], random.Random(seed)

    def face(self, pts, col, vary=.10):
        pts = [V((x, -z, y)) for x, y, z in pts]
        n = (pts[1] - pts[0]).cross(pts[2] - pts[0]).normalized()
        base, k = len(self.v), 1 + self.rng.uniform(-vary, vary)
        for p in pts:
            self.v.append(p), self.n.append(n), self.c.append(col * k)
        self.f.append(tuple(range(base, base + len(pts))))

    def frustum(self, at, yaw, lo, hi, y0, y1, col, vary=.10, dark=1.):
        """Four-sided block with half sizes lo at y0 and hi at y1, turned by yaw around at."""
        def ring(h, y):
            return [(at[0] + cos(yaw) * x * h[0] - sin(yaw) * z * h[1], y, at[1] + sin(yaw) * x * h[0] + cos(yaw) * z * h[1])
                    for x, z in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        a, b = ring(lo, y0), ring(hi, y1)
        for i in range(4):
            j = (i + 1) % 4
            self.face([a[j], a[i], b[i], b[j]], col, vary)
        self.face(b[::-1], col, vary), self.face(a, col * .5 * dark, vary)


def village():
    """A jetty of stilt bungalows running out from the middle island."""
    g, glow = Solid(41), Solid(42)
    plank, post, wall, thatch = srgb("a98256"), srgb("6b4f38"), srgb("d9b98a"), srgb("a8844e")
    start, end = V((-17, 102)), V((-9, 72))
    axis = (end - start).normalized()
    side, yaw, length = V((-axis.y, axis.x)), math.atan2(axis.y, axis.x), (end - start).length

    def deck(at, turn, half, y=-.2):
        g.frustum(at, turn, half, half, y - .18, y, plank, .16)
        for sx in (-1, 1):
            for sz in (-1, 1):
                p = (at[0] + cos(turn) * sx * (half[0] - .2) - sin(turn) * sz * (half[1] - .2),
                     at[1] + sin(turn) * sx * (half[0] - .2) + cos(turn) * sz * (half[1] - .2))
                g.frustum(p, turn, (.10, .10), (.10, .10), -4, y - .15, post)

    for i in range(10):
        deck(start + axis * (length * (i + .5) / 10), yaw, (length / 20 - .02, .75))
    for i in range(7):
        out = 1 if i % 2 else -1
        last = i == 6
        hub = end + axis * 3.4 if last else start + axis * (length * (.22 + .125 * i))
        at = hub if last else hub + side * out * 4.7
        if not last:
            deck(hub + side * out * 1.5, yaw + pi / 2, (1.0, .5))
        w = 2.5 if last else 2.15
        deck(at, yaw, (w + .55, w + .55), -.1)
        g.frustum(at, yaw, (w - .35, w - .35), (w - .35, w - .35), -.1, 2.15, wall, .08)
        for k in range(4):
            t, r = yaw + k * pi / 2, w - .33
            c = (at[0] + cos(t) * r, at[1] + sin(t) * r)
            for off, wid, y0, y1 in ((-.75, .34, .85, 1.7), (.75, .34, .85, 1.7), (0, .36, -.05, 1.75)):
                q = (c[0] - sin(t) * off, c[1] + cos(t) * off)
                g.frustum(q, t, (.03, wid + .08), (.03, wid + .08), y0 - .07, y1 + .07, post)
                glow.frustum(q, t, (.05, wid), (.05, wid), y0, y1, V((1, 1, 1)), 0)
        roof, y = w + .75, 1.95
        for k in range(5):
            nxt = roof * (.74 if k < 4 else .10)
            rise = .62 + .10 * k
            g.frustum(at, yaw, (roof, roof), (nxt, nxt), y, y + rise, thatch * (.82 + .07 * k), .13)
            roof, y = nxt * 1.10, y + rise - .10
        for sx in (-1, 1):
            for k in range(4):
                along = at + axis * (sx * (w + .5)) + side * ((k - 1.5) * (w + .5) * .66)
                g.frustum(along, yaw, (.05, .05), (.05, .05), -.1, .75, post)
    return (make_mesh("Village", g.v, g.f, g.c, None, g.n), make_mesh("VillageGlow", glow.v, glow.f, glow.c, None, glow.n))


SHORE_MIN, SHORE_SPAN, SHORE_PX = (-150., -95.), 300., 512


def shore_map(objs):
    """Bake sea-floor height and a soft lagoon tint over the 300 m square around the court."""
    import numpy as np
    vs, fs = [], []
    for o in objs:
        base = len(vs)
        vs += [v.co.copy() for v in o.data.vertices]
        fs += [tuple(base + i for i in p.vertices) for p in o.data.polygons]
    tree, floor = BVHTree.FromPolygons(vs, fs), np.full((SHORE_PX, SHORE_PX), -3.2)
    for j in range(SHORE_PX):
        for i in range(SHORE_PX):
            x, z = (SHORE_MIN[k] + SHORE_SPAN * (q + .5) / SHORE_PX for k, q in ((0, i), (1, j)))
            hit = tree.ray_cast(V((x, -z, 90)), V((0, 0, -1)))
            if hit[0]:
                floor[j, i] = max(-3.2, hit[0].z)

    def blur(a, r):
        for axis in (0, 1):
            for _ in range(3):
                pad = np.pad(a, [(r + 1, r) if k == axis else (0, 0) for k in (0, 1)], mode="edge")
                c = np.cumsum(pad, axis=axis)
                a = (np.take(c, range(2 * r + 1, c.shape[axis]), axis) - np.take(c, range(c.shape[axis] - 2 * r - 1), axis)) / (2 * r + 1)
        return a

    land = (floor > -2.4).astype(float)
    tint = np.clip(blur(land, 5) * .75 + blur(land, 13) * 1.1 + blur(land, 30) * .5, 0, 1)
    bars = np.array([[noise.noise(V((i * .021, j * .034, 5.5))) + .5 * noise.noise(V((i * .06, j * .09, 1.5))) for i in range(SHORE_PX)] for j in range(SHORE_PX)])
    tint = np.clip(tint + np.clip(bars - .12, 0, 1) * .75, 0, 1)
    px = np.zeros((SHORE_PX, SHORE_PX, 4), np.float32)
    px[..., 0], px[..., 1], px[..., 3] = np.clip((floor + 3.2) / 4.8, 0, 1), tint, 1
    img = bpy.data.images.new("shore", SHORE_PX, SHORE_PX)
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(px[::-1].ravel())  # Blender stores the bottom row first
    img.filepath_raw, img.file_format = str(OUTPUT / "shore.png"), "PNG"
    img.save()
    print(f"[PNG] shore.png: {(OUTPUT / 'shore.png').stat().st_size / 1024:.0f} KB")


def build_islands():
    clear()
    objs = [island(spec, i + 1) for i, spec in enumerate(ISLANDS)]
    OUTPUT.mkdir(parents=True, exist_ok=True)
    shore_map(objs)
    for o in objs:
        print("   ", o.name, "canopy", len(o["canopy"]) // 5, "palms", len(o["palms"]) // 5)
    export([*objs, *village()], "islands")


if __name__ == "__main__":
    wanted = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    for key, fn in (("crowd", build_crowd), ("flora", build_flora), ("islands", build_islands)):
        if not wanted or key in wanted:
            fn()
