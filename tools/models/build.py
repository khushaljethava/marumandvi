# Clay models for People of Mandvi (style-clay3d), built from code so they're reproducible.
#   npm run build:models   (= blender -b --factory-startup -P tools/models/build.py)
# Writes web/public/models/{player,cow}.glb. Game axes: Y up, +Z forward → build in Blender facing -Y, Z up.
#
# Clay recipe (from .claude/skills/style-clay3d):
#   - body forms in one colour are fused by voxel remesh + smoothing (the SDF smooth-union of the skill)
#   - pressed-on pieces (eyes, nose, mouth, hair clumps, buttons) stay separate, sitting ON the surface
#   - every piece gets lumps (Perlin dents), then AO is baked into the vertex colours by ray casting
#   - the walk cycle is on twos with constant (STEP) keys: stop motion
import bpy, bmesh, math, os
from mathutils import Matrix, Vector, noise
from mathutils.bvhtree import BVHTree

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'web', 'public', 'models')


def lin(hex_):  # sRGB hex → linear RGBA (glTF COLOR_0 is linear)
    c = [((hex_ >> s) & 255) / 255 for s in (16, 8, 0)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c] + [1.0]


# ---------- primitive pieces, all into one bmesh ----------
def ball(bm, c, r, s=(1, 1, 1), seg=20):
    m = Matrix.Translation(c) @ Matrix.Diagonal((*s, 1))
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg // 2 + 2, radius=r, matrix=m)


def stick(bm, a, b, r, seg=14):  # capsule a → b
    a, b = Vector(a), Vector(b)
    d = b - a
    rot = d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r, radius2=r, depth=d.length,
                          matrix=Matrix.Translation((a + b) / 2) @ rot)
    ball(bm, a, r, seg=seg); ball(bm, b, r, seg=seg)


def disc(bm, c, r, t, axis='Y', seg=18):  # flat pressed-on disc, thickness t, facing ±axis
    rot = {'X': Matrix.Rotation(math.pi / 2, 4, 'Y'), 'Y': Matrix.Rotation(math.pi / 2, 4, 'X'), 'Z': Matrix.Identity(4)}[axis]
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r, radius2=r * 0.92, depth=t,
                          matrix=Matrix.Translation(c) @ rot)


def slab(bm, c, size):
    bmesh.ops.create_cube(bm, size=1, matrix=Matrix.Translation(c) @ Matrix.Diagonal((*size, 1)))


# ---------- a coloured piece group → mesh data ----------
def piece(build, color, fuse=0.0, smooth=6, lump=0.01, decimate=1.0):
    """build(bm) adds primitives. fuse>0: voxel-remesh at that size so touching forms melt into one."""
    bm = bmesh.new(); build(bm)
    me = bpy.data.meshes.new('p'); bm.to_mesh(me); bm.free()
    if fuse:
        ob = bpy.data.objects.new('tmp', me); bpy.context.scene.collection.objects.link(ob)
        r = ob.modifiers.new('r', 'REMESH'); r.mode = 'VOXEL'; r.voxel_size = fuse
        s = ob.modifiers.new('s', 'SMOOTH'); s.factor = 0.6; s.iterations = smooth
        if decimate < 1: d = ob.modifiers.new('d', 'DECIMATE'); d.ratio = decimate
        me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bpy.data.objects.remove(ob)
    for v in me.vertices:  # hand-made: dents and bulges, never a perfect form
        v.co += v.normal * lump * noise.noise(v.co * 7.0)
    col = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    for d in col.data: d.color = lin(color)
    return me


def join(meshes):
    bm = bmesh.new()
    for me in meshes: bm.from_mesh(me)
    me = bpy.data.meshes.new('j'); bm.to_mesh(me); bm.free()
    me.color_attributes.active_color = me.color_attributes['Color']
    for p in me.polygons: p.use_smooth = True
    return me


def part(name, meshes, pivot=(0, 0, 0)):
    """Object whose origin is `pivot` (joints rotate about it); meshes are built in model space."""
    me = join(meshes); me.transform(Matrix.Translation(-Vector(pivot)))
    ob = bpy.data.objects.new(name, me); ob.location = pivot
    bpy.context.scene.collection.objects.link(ob)
    return ob


def bake_ao(objs, rays=14, reach=0.35, strength=0.6):
    """Ambient occlusion into vertex colours: darker in creases (armpits, under the nose, between legs)."""
    verts, polys = [], []
    for o in objs:
        m, base = o.matrix_world, len(verts)
        verts += [m @ v.co for v in o.data.vertices]
        polys += [tuple(i + base for i in p.vertices) for p in o.data.polygons]
    tree = BVHTree.FromPolygons(verts, polys)
    dirs = [Vector((math.cos(i * 2.39996) * math.sin(e), math.sin(i * 2.39996) * math.sin(e), math.cos(e)))
            for i in range(rays) for e in [math.acos(1 - (i + 0.5) / rays)]]  # golden-spiral hemisphere
    for o in objs:
        m, n3 = o.matrix_world, o.matrix_world.to_3x3()
        col = o.data.color_attributes['Color'].data
        for v in o.data.vertices:
            p, n = m @ v.co, (n3 @ v.normal).normalized()
            rot = n.to_track_quat('Z', 'Y')
            hit = sum(1 for d in dirs if tree.ray_cast(p + n * 0.006, rot @ d, reach)[0] is not None)
            k = 1 - strength * hit / rays
            c = col[v.index].color; col[v.index].color = (c[0] * k, c[1] * k, c[2] * k, 1)


def export(name, objs):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs: o.select_set(True)
    os.makedirs(OUT, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, name + '.glb'), export_format='GLB', use_selection=True,
                              export_yup=True, export_apply=True, export_materials='NONE', export_vertex_color='ACTIVE',
                              export_animations=True, export_animation_mode='SCENE', export_anim_scene_split_object=False,
                              export_force_sampling=False, export_optimize_animation_size=False)
    tris = sum(len(p.vertices) - 2 for o in objs if o.type == 'MESH' for p in o.data.polygons)
    print(f'[models] {name}.glb  objects={len(objs)}  tris={tris}')


def reset():
    for o in list(bpy.data.objects): bpy.data.objects.remove(o)
    for me in list(bpy.data.meshes): bpy.data.meshes.remove(me)
    for a in list(bpy.data.actions): bpy.data.actions.remove(a)


# ======================= PLAYER: a Kutchi kid in a kurta =======================
KURTA, PANTS, SKIN, HAIR, SHOE, GOLD = 0xff6b6b, 0x264653, 0xc68642, 0x2b1d14, 0x5a3a28, 0xffd166
HEAD_C, HEAD_R, HEAD_S = Vector((0, 0, 2.16)), 0.33, (1, 0.95, 1.12)


def on_head(x, z, out=0.012):
    """Point on the front of the egg head at (x, z), nudged `out` in front: pressed pieces sit ON it."""
    sx, sy, sz = (HEAD_R * s for s in HEAD_S)
    u = 1 - (x / sx) ** 2 - ((z - HEAD_C.z) / sz) ** 2
    return Vector((x, -sy * math.sqrt(max(u, 0)) - out, z))


def player():
    reset()
    objs = []
    body = [
        piece(lambda bm: (slab(bm, (0, 0, 1.36), (0.66, 0.38, 0.86)), ball(bm, (0, 0, 1.02), 0.36, (1.05, 0.62, 0.3))),
              KURTA, fuse=0.03, smooth=8, lump=0.012, decimate=0.35),  # kurta slab, flares a little at the hem
        piece(lambda bm: (stick(bm, (0, 0, 1.78), (0, 0, 1.92), 0.1), ball(bm, HEAD_C, HEAD_R, HEAD_S, 28),
                          ball(bm, (-0.33, 0, 2.15), 0.07, (0.6, 1, 1)), ball(bm, (0.33, 0, 2.15), 0.07, (0.6, 1, 1))),
              SKIN, fuse=0.022, smooth=6, lump=0.008, decimate=0.35),  # neck + big egg head + ears
        # pressed-on pieces (hard joins, visible seams)
        piece(lambda bm: [ball(bm, c, r, (1, 1, 0.85), 12) for c, r in [
            ((-0.2, -0.05, 2.47), 0.14), ((0, -0.1, 2.53), 0.15), ((0.2, -0.05, 2.47), 0.14), ((-0.27, 0.08, 2.32), 0.13),
            ((0.27, 0.08, 2.32), 0.13), ((0, 0.14, 2.45), 0.17), ((-0.12, 0.2, 2.25), 0.14), ((0.12, 0.2, 2.25), 0.14),
            ((-0.1, -0.22, 2.42), 0.1), ((0.1, -0.2, 2.44), 0.1)]], HAIR, lump=0.01),  # hair in clumps
        piece(lambda bm: [disc(bm, on_head(x, 2.22, 0.004), 0.075, 0.025) for x in (-0.11, 0.11)], 0xffffff, lump=0.002),
        piece(lambda bm: [disc(bm, on_head(x * 1.05, 2.21, 0.02), 0.034, 0.02) for x in (-0.11, 0.11)], 0x111111, lump=0),
        piece(lambda bm: [stick(bm, on_head(x - 0.04, 2.33 + (0.012 if x > 0 else 0), 0.01), on_head(x + 0.04, 2.33, 0.01), 0.014, 8)
                          for x in (-0.11, 0.11)], HAIR, lump=0),  # eyebrows (one raised: cheeky)
        piece(lambda bm: ball(bm, on_head(0, 2.1, 0.035), 0.055, seg=14), 0xb5733a, lump=0.004),  # ball nose
        piece(lambda bm: [stick(bm, on_head(a, 1.985 + 1.6 * a * a, 0.008), on_head(b, 1.985 + 1.6 * b * b, 0.008), 0.016, 8)
                          for a, b in [(-0.1, -0.035), (-0.035, 0.035), (0.035, 0.1)]], 0x8b2e2e, lump=0),  # smile
        piece(lambda bm: [disc(bm, on_head(x, 2.05, 0.0), 0.05, 0.012) for x in (-0.19, 0.19)], 0xf28482, lump=0),  # cheeks
        piece(lambda bm: [ball(bm, (math.sin(a) * 0.15, -math.cos(a) * 0.12 - 0.02, 1.8), 0.05, (1, 1, 0.6), 10)
                          for a in [i * 0.42 - 1.05 for i in range(6)]], GOLD, lump=0.004),  # collar beads
        piece(lambda bm: [disc(bm, (0, -0.205, z), 0.035, 0.02) for z in (1.62, 1.46, 1.3)], GOLD, lump=0),  # buttons
    ]
    torso = part('torso', body); objs.append(torso)

    for sx in (-1, 1):  # legs: pants capsule + shoe, pivot at the hip
        leg = [piece(lambda bm: stick(bm, (sx * 0.16, 0, 0.9), (sx * 0.17, 0, 0.18), 0.125), PANTS, fuse=0.025, lump=0.008, decimate=0.4),
               piece(lambda bm: ball(bm, (sx * 0.17, -0.07, 0.08), 0.14, (0.95, 1.5, 0.62)), SHOE, fuse=0.025, lump=0.006, decimate=0.4)]
        objs.append(part('leg_l' if sx < 0 else 'leg_r', leg, (sx * 0.16, 0, 0.92)))
    for sx in (-1, 1):  # arms: sausage sleeve + cuff along the limb, mitten hand with 4 fingers, pivot at the shoulder
        sh, wr = Vector((sx * 0.4, 0, 1.68)), Vector((sx * 0.5, 0, 1.08))
        ax = (wr - sh).normalized()
        arm = [piece(lambda bm: stick(bm, sh, wr - ax * 0.1, 0.105), KURTA, fuse=0.025, lump=0.008, decimate=0.4),
               piece(lambda bm: stick(bm, wr - ax * 0.12, wr - ax * 0.06, 0.112), GOLD, lump=0.003),  # cuff follows the limb
               piece(lambda bm: ball(bm, wr + ax * 0.05, 0.085, (0.8, 1, 1.1)), SKIN, fuse=0.018, lump=0.004),
               piece(lambda bm: [stick(bm, wr + ax * 0.1 + Vector((sx * 0.01, f * 0.035, 0)),
                                       wr + ax * 0.2 + Vector((sx * 0.015, f * 0.04, 0)), 0.022, 8) for f in (-1.5, -0.5, 0.5, 1.5)]
                     + [stick(bm, wr + ax * 0.05 + Vector((-sx * 0.05, -0.06, 0)), wr + ax * 0.1 + Vector((-sx * 0.07, -0.09, 0)), 0.025, 8)],
                     SKIN, lump=0)]  # four fingers + thumb on the inner side
        objs.append(part('arm_l' if sx < 0 else 'arm_r', arm, sh))
    bake_ao(objs)

    # walk cycle: 1 s at 24 fps, on twos (a new drawing every 2 frames), CONSTANT keys → glTF STEP = stop motion
    sc = bpy.context.scene; sc.render.fps = 24; sc.frame_start, sc.frame_end = 0, 24
    swing = {'leg_l': 0.55, 'leg_r': -0.55, 'arm_l': -0.5, 'arm_r': 0.5}
    for f in range(0, 25, 2):
        ph = math.sin(f / 24 * 2 * math.pi)
        for o in objs:
            if o.name in swing:
                o.rotation_euler = (swing[o.name] * ph, 0, 0); o.keyframe_insert('rotation_euler', frame=f)
        torso.location = (0, 0, 0.035 * abs(math.cos(f / 24 * 2 * math.pi))); torso.keyframe_insert('location', frame=f)
        torso.rotation_euler = (0, 0.05 * ph, 0); torso.keyframe_insert('rotation_euler', frame=f)
    for o in objs:  # CONSTANT keys → glTF STEP (Blender 5 ignores the new-key preference, so set each key)
        for fc in fcurves(o):
            for kp in fc.keyframe_points: kp.interpolation = 'CONSTANT'
    export('player', objs)


def fcurves(ob):  # Blender 5 stores F-curves in slotted actions (channel bags); older ones on the action
    a = ob.animation_data.action
    try:
        from bpy_extras.anim_utils import action_get_channelbag_for_slot
        return action_get_channelbag_for_slot(a, ob.animation_data.action_slot).fcurves
    except ImportError:
        return a.fcurves


# ======================= COW: Kankrej zebu (Kutch), tinted per instance in-game =======================
def cow():
    reset()
    W = 0xffffff  # white: the game multiplies by the instance tint
    body = piece(lambda bm: (
        ball(bm, (0, 0.05, 1.14), 1, (0.54, 1.02, 0.5), 28),  # barrel, stocky
        ball(bm, (0, -0.55, 1.6), 0.3, (0.9, 1, 1)),  # zebu hump
        stick(bm, (0, -0.8, 1.36), (0, -1.12, 1.5), 0.27),  # neck
        ball(bm, (0, -1.33, 1.48), 1, (0.23, 0.3, 0.24)),  # head
        ball(bm, (0, -0.95, 0.98), 1, (0.09, 0.36, 0.3)),  # dewlap
        *[stick(bm, (sx * 0.3, sz * 0.6, 0.95), (sx * 0.29, sz * 0.62, 0.16), 0.15) for sx in (-1, 1) for sz in (-1, 1)],  # sturdy legs
        stick(bm, (0, 1.04, 1.3), (0, 1.12, 0.6), 0.045),  # tail
    ), W, fuse=0.04, smooth=8, lump=0.02, decimate=0.12)
    parts = [body,
             piece(lambda bm: ball(bm, (0, -1.6, 1.38), 0.16, (1, 0.9, 0.85)), 0xcfcfcf, lump=0.006),  # muzzle, pressed on
             piece(lambda bm: [disc(bm, (sx * 0.06, -1.74, 1.38), 0.028, 0.02) for sx in (-1, 1)], 0x333333, lump=0),  # nostrils
             piece(lambda bm: [ball(bm, (sx * 0.31, -1.28, 1.56), 1, (0.17, 0.06, 0.08), 12) for sx in (-1, 1)], W, lump=0.006),  # ears
             piece(lambda bm: [stick(bm, (sx * a[0], a[1], a[2]), (sx * b[0], b[1], b[2]), r, 10) for sx in (-1, 1)
                               for a, b, r in [((0.12, -1.3, 1.66), (0.3, -1.28, 1.76), 0.06), ((0.3, -1.28, 1.76), (0.4, -1.24, 1.94), 0.05),
                                               ((0.4, -1.24, 1.94), (0.34, -1.2, 2.12), 0.04), ((0.34, -1.2, 2.12), (0.27, -1.2, 2.2), 0.03)]],
                 0xe9d8a6, fuse=0.015, smooth=4, lump=0.004, decimate=0.3),  # Kankrej lyre horns: out, up, then in, tapering
             piece(lambda bm: [disc(bm, (sx * 0.225, -1.42, 1.56), 0.045, 0.02, 'X') for sx in (-1, 1)], 0x111111, lump=0),  # eyes
             piece(lambda bm: [disc(bm, (sx * 0.29, sz * 0.62, 0.05), 0.16, 0.1, 'Z') for sx in (-1, 1) for sz in (-1, 1)], 0x3a3a3a, lump=0.004),
             piece(lambda bm: ball(bm, (0, 1.13, 0.54), 0.08, (1, 1, 1.4), 10), 0x3a3a3a, lump=0.006)]  # tail tuft
    ob = part('cow', parts)
    bake_ao([ob], reach=0.5)
    export('cow', [ob])


# ---------- shared ride helpers ----------
def seat(z, y=0.0):
    """Empty node 'seat' = top of the saddle/seat. The game sits the rider's hips on it."""
    e = bpy.data.objects.new('seat', None); e.location = (0, y, z)
    bpy.context.scene.collection.objects.link(e)
    return e


def tyre(bm, c, R, r, n=16):  # ring of clay balls around the X axis; fused it becomes a squashy donut
    for i in range(n):
        a = i / n * 2 * math.pi
        ball(bm, (c[0], c[1] + math.cos(a) * R, c[2] + math.sin(a) * R), r, (0.8, 1, 1), 10)


def animate(objs, keys, frames=24):
    """keys(f, ph) sets transforms for drawing f (ph = 0..1 through the cycle). On twos, CONSTANT keys."""
    sc = bpy.context.scene; sc.render.fps = 24; sc.frame_start, sc.frame_end = 0, frames
    for f in range(0, frames + 1, 2):
        keys(f, f / frames)
        for o in objs:
            if o.type == 'MESH':
                o.keyframe_insert('rotation_euler', frame=f); o.keyframe_insert('location', frame=f)
    for o in objs:
        if o.animation_data:
            for fc in fcurves(o):
                for kp in fc.keyframe_points: kp.interpolation = 'CONSTANT'


# ======================= CAMEL: Kutchi dromedary with a festive blanket =======================
CAMEL, PAD, BLANKET, BORDER, MIRROR, TASSEL = 0xc8a06a, 0x8a6a45, 0xd62828, 0xffd166, 0xf1faee, 0x2a9d8f


def camel():
    reset()
    body = part('body', [
        piece(lambda bm: (ball(bm, (0, 0.05, 1.92), 1, (0.52, 1.08, 0.5), 28), ball(bm, (0, 0.1, 2.42), 0.44, (0.95, 1.15, 0.85)),
                          stick(bm, (0, 1.0, 2.05), (0, 1.12, 1.35), 0.045)),  # barrel + one hump + tail
              CAMEL, fuse=0.035, smooth=8, lump=0.02, decimate=0.2),
        piece(lambda bm: ball(bm, (0, 0.1, 2.62), 1, (0.46, 0.5, 0.2), 24), BLANKET, lump=0.006),  # saddle cap draped on the hump
        piece(lambda bm: [slab(bm, (sx * 0.53, 0.1, 2.08), (0.06, 0.8, 0.5)) for sx in (-1, 1)], BLANKET, fuse=0.025, smooth=3,
              lump=0.006, decimate=0.5),  # blanket flaps down the sides
        piece(lambda bm: [stick(bm, (sx * 0.56, -0.3, 1.83), (sx * 0.56, 0.5, 1.83), 0.03, 8) for sx in (-1, 1)], BORDER, lump=0.003),
        piece(lambda bm: [disc(bm, (sx * 0.565, y, z), 0.045, 0.015, 'X') for sx in (-1, 1) for y in (-0.15, 0.1, 0.35)
                          for z in (1.98, 2.2)], MIRROR, lump=0),  # Kutchi mirror work
        piece(lambda bm: [ball(bm, (sx * 0.56, y, 1.74), 0.045, (1, 1, 1.5), 8) for sx in (-1, 1)
                          for y in (-0.3, -0.1, 0.1, 0.3, 0.5)], TASSEL, lump=0.003),  # tassels
    ])
    neck = part('neck', [
        piece(lambda bm: (stick(bm, (0, -0.85, 2.0), (0, -1.22, 2.5), 0.22), stick(bm, (0, -1.22, 2.5), (0, -1.3, 2.95), 0.17),
                          ball(bm, (0, -1.45, 3.02), 1, (0.15, 0.3, 0.15)),  # head, long snout
                          *[ball(bm, (sx * 0.12, -1.33, 3.16), 0.05, (1, 0.7, 1.3), 8) for sx in (-1, 1)]),  # ears
              CAMEL, fuse=0.025, smooth=6, lump=0.01, decimate=0.3),
        piece(lambda bm: [disc(bm, (sx * 0.145, -1.47, 3.06), 0.035, 0.015, 'X') for sx in (-1, 1)], 0x111111, lump=0),  # eyes
        piece(lambda bm: [stick(bm, (sx * 0.15, -1.43, 3.1), (sx * 0.15, -1.53, 3.09), 0.022, 8) for sx in (-1, 1)], CAMEL, lump=0),  # sleepy lids
        piece(lambda bm: stick(bm, (-0.07, -1.74, 2.96), (0.07, -1.74, 2.96), 0.03, 8), 0x6b4f35, lump=0),  # mouth line
        piece(lambda bm: [ball(bm, (math.sin(a) * 0.17, -1.0 - math.cos(a) * 0.02, 2.22 + math.cos(a) * 0.17), 0.04, seg=8)
                          for a in [i * 0.5 for i in range(13)]], BORDER, lump=0.003),  # bead necklace
    ], pivot=(0, -0.8, 2.0))
    legs = []
    for sx in (-1, 1):
        for sy in (-1, 1):  # front (-y) and back (+y)
            hip = (sx * 0.29, sy * 0.68, 1.6)
            legs.append(part(f'leg_{"f" if sy < 0 else "b"}{"l" if sx < 0 else "r"}', [
                piece(lambda bm: (stick(bm, hip, (sx * 0.29, sy * 0.7, 0.9), 0.17), ball(bm, (sx * 0.29, sy * 0.7, 0.86), 0.13),
                                  stick(bm, (sx * 0.29, sy * 0.7, 0.86), (sx * 0.29, sy * 0.7, 0.12), 0.1)),
                      CAMEL, fuse=0.025, smooth=6, lump=0.008, decimate=0.3),  # thick thigh, knobbly knee, thin shin
                piece(lambda bm: disc(bm, (sx * 0.29, sy * 0.7 - 0.03, 0.05), 0.16, 0.1, 'Z'), PAD, lump=0.004),  # foot pad
            ], pivot=hip))
    st = seat(2.8, 0.1)
    objs = [body, neck] + legs
    bake_ao(objs, reach=0.45)

    def keys(f, ph):  # camels pace: both legs on one side swing together
        sw = math.sin(ph * 2 * math.pi)
        for o in legs:
            o.rotation_euler = ((0.35 if o.name[-1] == 'l' else -0.35) * sw, 0, 0)
        neck.rotation_euler = (0.06 * math.sin(ph * 4 * math.pi), 0, 0)
        body.location = (0, 0, 0.04 * abs(math.cos(ph * 2 * math.pi))); body.rotation_euler = (0, 0.04 * sw, 0)
    animate(objs, keys)
    export('camel', objs + [st])


# ======================= CHHAKDO: Saurashtra/Kutch bike-front cart =======================
TYRE, HUB, CHROME, TANK, CART, RAIL, CANOPY = 0x2b2b2b, 0xb8bec6, 0xc9d1d9, 0xd62828, 0xf4d35e, 0x2a9d8f, 0x2b9348


def chhakdo():  # driver's seat at the origin (the game puts the rider at the vehicle's position)
    reset()
    wheels = []
    for name, c in [('wheel_f', (0, -0.98, 0.4)), ('wheel_rl', (-0.84, 1.3, 0.4)), ('wheel_rr', (0.84, 1.3, 0.4))]:
        wheels.append(part(name, [
            piece(lambda bm: tyre(bm, c, 0.3, 0.1), TYRE, fuse=0.025, smooth=6, lump=0.006, decimate=0.1),
            piece(lambda bm: disc(bm, c, 0.14, 0.14, 'X'), HUB, lump=0.003),
            piece(lambda bm: [stick(bm, (c[0], c[1] + math.cos(a) * 0.05, c[2] + math.sin(a) * 0.05),
                                    (c[0], c[1] + math.cos(a) * 0.24, c[2] + math.sin(a) * 0.24), 0.02, 6)
                              for a in [i * math.pi / 2 for i in range(4)]], HUB, lump=0),  # spokes, so you see it turn
        ], pivot=c))
    body = part('body', [
        piece(lambda bm: slab(bm, (0, 0, 1.05), (0.44, 0.58, 0.13)), 0x3d2c23, fuse=0.02, smooth=4, lump=0.006, decimate=0.5),  # seat
        piece(lambda bm: (ball(bm, (0, -0.48, 1.16), 1, (0.21, 0.33, 0.15)),), TANK, fuse=0.02, smooth=4, lump=0.006, decimate=0.4),
        piece(lambda bm: (slab(bm, (0, -0.1, 0.66), (0.42, 0.62, 0.36)), slab(bm, (0, 0.55, 0.62), (0.26, 1.2, 0.16))),
              0x6c757d, fuse=0.025, smooth=4, lump=0.008, decimate=0.12),  # engine + chassis beam
        piece(lambda bm: (*[stick(bm, (sx * 0.09, -0.68, 1.25), (sx * 0.09, -0.98, 0.42), 0.035, 8) for sx in (-1, 1)],
                          stick(bm, (-0.42, -0.72, 1.42), (0.42, -0.72, 1.42), 0.03, 8)), CHROME, lump=0),  # fork + handlebar
        piece(lambda bm: [ball(bm, (sx * 0.44, -0.72, 1.42), 0.05, (1.6, 1, 1), 8) for sx in (-1, 1)], 0x111111, lump=0.003),  # grips
        piece(lambda bm: ball(bm, (0, -0.86, 1.3), 0.13, (1, 0.8, 1)), CHROME, lump=0.004),  # headlamp shell
        piece(lambda bm: disc(bm, (0, -0.97, 1.3), 0.09, 0.02), 0xfff3b0, lump=0),  # lamp glass
        piece(lambda bm: slab(bm, (0, 1.2, 0.86), (1.55, 1.75, 0.16)), 0xb5651d, fuse=0.03, smooth=3, lump=0.008, decimate=0.06),  # bed (flat: few tris needed)
        piece(lambda bm: (*[slab(bm, (sx * 0.76, 1.2, 1.1), (0.07, 1.75, 0.34)) for sx in (-1, 1)],
                          slab(bm, (0, 2.06, 1.1), (1.55, 0.07, 0.34))), RAIL, fuse=0.025, smooth=3, lump=0.006, decimate=0.06),
        piece(lambda bm: [disc(bm, (sx * 0.8, y, 1.1), 0.07, 0.015, 'X') for sx in (-1, 1) for y in (0.6, 1.0, 1.4, 1.8)],
              BORDER, lump=0),  # painted flowers on the rails
        piece(lambda bm: [disc(bm, (sx * 0.81, y, 1.1), 0.03, 0.015, 'X') for sx in (-1, 1) for y in (0.6, 1.0, 1.4, 1.8)],
              0xe63946, lump=0),
        piece(lambda bm: [stick(bm, (sx * 0.72, y, 0.95), (sx * 0.72, y, 2.55), 0.03, 8) for sx in (-1, 1) for y in (0.4, 2.0)],
              CHROME, lump=0),  # canopy posts: over the bed only, the driver rides in the open
        piece(lambda bm: slab(bm, (0, 1.22, 2.6), (1.65, 1.85, 0.1)), CANOPY, fuse=0.03, smooth=3, lump=0.008, decimate=0.06),
        piece(lambda bm: [ball(bm, (sx * 0.83, y, 2.48), 0.045, (1, 1, 1.5), 8) for sx in (-1, 1)
                          for y in [0.35 + i * 0.25 for i in range(8)]], BORDER, lump=0.003),  # fringe
        piece(lambda bm: [ball(bm, (x, 0.29, 2.48), 0.045, (1, 1, 1.5), 8) for x in [-0.75 + i * 0.25 for i in range(7)]],
              0xe63946, lump=0.003),
    ])
    st = seat(1.115)
    objs = [body] + wheels
    bake_ao(objs, reach=0.4)

    def keys(f, ph):
        for wh in wheels: wh.rotation_euler = (-ph * 2 * math.pi, 0, 0)  # roll forward
        body.location = (0, 0, 0.02 * abs(math.sin(ph * 6 * math.pi)))  # engine judder
    animate(objs, keys)
    export('chhakdo', objs + [st])


# ======================= TOWN KIT: props the game scatters over the real map (one .glb, named nodes) =======================
def flatten_above(me, z):  # cut a fused blob flat (a deck): clamp everything above z
    for v in me.vertices:
        if v.co.z > z: v.co.z = z + (v.co.z - z) * 0.05
    return me


def kit():
    reset()
    objs = []
    add = lambda name, meshes: objs.append(part(name, meshes))

    # rooftop Sintex water tank: ribbed black drum on a little stand
    add('tank', [  # ×~7000 rooftops in-game: ~100 tris
        piece(lambda bm: slab(bm, (0, 0, 0.12), (0.8, 1.0, 0.24)), 0x9a9a9a, lump=0.006),
        piece(lambda bm: [bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=r, radius2=r, depth=0.3,
                                                matrix=Matrix.Translation((0, 0, z))) for z, r in [(0.4, 0.55), (0.7, 0.59), (1.0, 0.55)]]
              + [ball(bm, (0, 0, 1.12), 0.55, (1, 1, 0.35), 8)], 0x2b2b2b, lump=0.01),
    ])
    # stair-room (mumty) on the roof: whitewashed, wooden door, pressed-on frame
    add('mumty', [
        piece(lambda bm: slab(bm, (0, 0, 1.2), (2.3, 2.3, 2.4)), 0xf6efe2, fuse=0.1, smooth=4, lump=0.03, decimate=0.02),  # ×~1700
        piece(lambda bm: slab(bm, (0, -1.17, 0.95), (0.95, 0.08, 1.9)), 0xffffff, lump=0.01),  # frame
        piece(lambda bm: slab(bm, (0, -1.2, 0.92), (0.75, 0.08, 1.8)), 0x2a9d8f, lump=0.01),  # painted door
    ])
    # street lamp: pole, arm over the road (+X), shade; the bulb is its own node so it can glow at night
    add('lamp', [
        piece(lambda bm: (stick(bm, (0, 0, 0.1), (0, 0, 4.6), 0.07, 6), stick(bm, (0, 0, 4.5), (0.9, 0, 4.75), 0.05, 6),
                          disc(bm, (0, 0, 0.12), 0.18, 0.24, 'Z', 8)), 0x355c4b, lump=0.006),
        piece(lambda bm: ball(bm, (0.95, 0, 4.72), 0.24, (1.1, 1, 0.45), 8), 0x355c4b, lump=0.006),
    ])
    add('lamp_glow', [piece(lambda bm: ball(bm, (0.95, 0, 4.6), 0.14, (1, 1, 0.7), 6), 0xffffff, lump=0)])

    # Mandvi dhow (vahan): fat wooden hull with a flat deck, raked bow stem, high stern, painted bands
    def hx(y, z):  # half-width of the hull ellipsoid at (y, z): bands and rails follow the curve
        return 1.6 * math.sqrt(max(0.0, 1 - (y / 4.8) ** 2 - ((z - 0.2) / 1.25) ** 2))
    hull = piece(lambda bm: (ball(bm, (0, 0, 0.2), 1, (1.6, 4.8, 1.25), 28),
                             stick(bm, (0, -4.2, 0.5), (0, -5.5, 2.1), 0.28, 10),  # bow stem, raked forward
                             slab(bm, (0, 3.9, 1.4), (2.2, 1.2, 1.8))),  # high stern
                 0x8b5a2b, fuse=0.07, smooth=6, lump=0.04, decimate=0.15)
    for v in hull.vertices:  # flat deck at 1.0 m, except the bow stem and stern rise above it
        if v.co.z > 1.0 and -4.3 < v.co.y < 3.2: v.co.z = 1.0 + (v.co.z - 1.0) * 0.05
    def band(z, off, r):
        ys = [-4.0 + i * 0.5 for i in range(15)]
        return lambda bm: [stick(bm, (sx * (hx(a, z) + off), a, z), (sx * (hx(b, z) + off), b, z), r, 6)
                           for sx in (-1, 1) for a, b in zip(ys, ys[1:])]
    add('dhow', [
        hull,
        piece(band(0.95, 0.04, 0.09), 0x5c3d1e, lump=0.004),  # gunwale rail
        piece(band(0.7, 0.02, 0.06), 0xf1faee, lump=0.003),  # white band
        piece(band(0.5, 0.02, 0.06), 0x1d6fa5, lump=0.003),  # blue band
        piece(lambda bm: slab(bm, (0, 2.6, 1.5), (1.9, 1.4, 1.0)), 0xa0522d, fuse=0.06, smooth=3, lump=0.02, decimate=0.1),  # cabin
        piece(lambda bm: (stick(bm, (0, -0.8, 1.0), (0, -0.6, 8.0), 0.13, 8),
                          stick(bm, (0, -3.8, 4.0), (0, 3.0, 8.8), 0.07, 8)), 0x5c3d1e, lump=0.006),  # mast + lateen yard
        piece(lambda bm: stick(bm, (0, -3.2, 4.5), (0, 2.4, 8.4), 0.22, 10), 0xf2e8cf, fuse=0.04, smooth=4, lump=0.02, decimate=0.2),
        piece(lambda bm: [disc(bm, (sx * (hx(y, 0.6) + 0.06), y, 0.6), 0.11, 0.03, 'X', 10) for sx in (-1, 1)
                          for y in (-2.4, -1.2, 0, 1.2)], 0xe63946, lump=0),  # painted roundels
    ])

    # trees: tops are WHITE so the game's per-instance green tint shows; AO darkens the hollows
    def trunk(pts, r):
        return lambda bm: [stick(bm, a, b, r * (1 - 0.15 * i), 8) for i, (a, b) in enumerate(zip(pts, pts[1:]))]
    add('neem_trunk', [piece(lambda bm: (trunk([(0, 0, 0), (0.05, 0, 1.6), (0.1, 0.05, 2.6)], 0.28)(bm),
                                         stick(bm, (0.05, 0, 1.8), (0.8, 0.3, 2.8), 0.12, 8),
                                         stick(bm, (0.05, 0, 1.9), (-0.7, -0.2, 2.9), 0.12, 8)),
                             0x7a5236, fuse=0.06, smooth=4, lump=0.03, decimate=0.04)])  # ×3500 in-game: keep it cheap
    add('neem_top', [piece(lambda bm: [ball(bm, c, r, (1, 1, 0.8), 12) for c, r in [
        ((0, 0, 3.6), 1.5), ((1.1, 0.4, 3.2), 1.0), ((-1.0, -0.3, 3.3), 1.1), ((0.2, -1.1, 3.1), 0.95),
        ((-0.3, 1.0, 3.2), 1.0), ((0.4, 0.2, 4.4), 1.0)]], 0xffffff, fuse=0.12, smooth=5, lump=0.12, decimate=0.035)])
    add('babool_trunk', [piece(lambda bm: (trunk([(0, 0, 0), (0.25, 0, 1.5), (0.5, 0.1, 2.6)], 0.2)(bm),
                                           stick(bm, (0.4, 0.05, 2.2), (-0.5, 0.2, 3.0), 0.09, 8)),
                               0x6b4a32, fuse=0.06, smooth=4, lump=0.03, decimate=0.05)])
    add('babool_top', [piece(lambda bm: [ball(bm, c, r, (1, 1, 0.35), 12) for c, r in [
        ((0.5, 0.1, 3.3), 1.6), ((-0.6, 0.3, 3.15), 1.1), ((1.4, -0.4, 3.1), 0.9), ((0.3, 1.1, 3.2), 0.9)]],
        0xffffff, fuse=0.12, smooth=4, lump=0.08, decimate=0.06)])
    palm_pts = [(0, 0, 0), (0.15, 0, 2.0), (0.45, 0, 4.0), (0.85, 0, 5.8), (1.1, 0, 6.6)]
    add('palm_trunk', [piece(trunk(palm_pts, 0.24), 0x8d7b68, fuse=0.06, smooth=3, lump=0.03, decimate=0.04)])
    def fronds(bm):  # each frond: a tapering chain of clay sausages drooping off the crown
        top = Vector(palm_pts[-1])
        for i in range(7):  # plain tapered tubes, no joint balls: a palm is ×hundreds in-game
            a = i / 7 * 2 * math.pi + 0.2
            d = Vector((math.cos(a), math.sin(a), 0))
            pts = [top + d * (t * 2.8) + Vector((0, 0, 0.6 * t - 1.7 * t * t)) for t in (0, 0.33, 0.66, 1.0)]
            for k, (p0, p1) in enumerate(zip(pts, pts[1:])):
                dd = p1 - p0
                bmesh.ops.create_cone(bm, cap_ends=True, segments=5, radius1=0.3 - 0.08 * k, radius2=0.22 - 0.08 * k,
                                      depth=dd.length * 1.15, matrix=Matrix.Translation((p0 + p1) / 2)
                                      @ dd.to_track_quat('Z', 'Y').to_matrix().to_4x4())
        for j in range(4):
            ball(bm, top + Vector((math.cos(j * 1.6) * 0.3, math.sin(j * 1.6) * 0.3, -0.35)), 0.17, seg=6)  # coconuts
    add('palm_top', [piece(fronds, 0xffffff, lump=0.03)])  # fronds stay separate pressed pieces (too thin to fuse)

    for o in objs:  # ponytail: per-node AO (cheap); nodes are placed separately in-game anyway
        bake_ao([o], reach=0.6)
    export('kit', objs)


# ======================= TRAFFIC: town vehicles + people (instanced in-game, tinted per instance) =======================
# WHITE parts take the instance tint (car paint, shirts, saris); dark parts stay dark under any tint.
SKIN2, HAIR2, GLASS, TYREC = 0xb07040, 0x2b1d14, 0x24323f, 0x222222


def wheels(bm, spots, R):  # cheap clay tyres: a fat disc on the X axis (traffic is instanced ×dozens)
    for c in spots:
        disc(bm, c, R, R * 0.7, 'X', 12)


def seated_rider(hip_y, seat_z, grip_y, grip_z, helmet=False):
    """A rider sitting on a two-wheeler, built as pieces. Shirt is white (tinted in-game)."""
    hz = seat_z + 0.08
    return [
        piece(lambda bm: (slab(bm, (0, hip_y, hz + 0.32), (0.42, 0.26, 0.6)),), 0xffffff, fuse=0.03, smooth=4, lump=0.01, decimate=0.15),
        piece(lambda bm: [(stick(bm, (sx * 0.13, hip_y, hz), (sx * 0.16, hip_y - 0.42, hz + 0.05), 0.09, 6),
                           stick(bm, (sx * 0.16, hip_y - 0.42, hz + 0.05), (sx * 0.17, hip_y - 0.5, 0.42), 0.08, 6))
                          for sx in (-1, 1)], 0x2f3e46, lump=0.004),  # trousers: thigh forward, shin down
        piece(lambda bm: [stick(bm, (sx * 0.22, hip_y, hz + 0.55), (sx * 0.3, grip_y, grip_z), 0.07, 6) for sx in (-1, 1)],
              0xffffff, lump=0.004),  # sleeves to the grips
        piece(lambda bm: ball(bm, (0, hip_y - 0.02, hz + 0.86), 0.17, (1, 0.95, 1.1), 10), SKIN2, lump=0.004),
        piece(lambda bm: ball(bm, (0, hip_y + 0.02, hz + 0.95), 0.185, (1.05, 1.05, 0.9), 10), 0x1d3557 if helmet else HAIR2, lump=0.004),
    ]


def traffic():
    reset()
    objs = []
    add = lambda name, meshes: objs.append(part(name, meshes))

    # Alto-style hatchback (paint = instance tint)
    add('car', [
        piece(lambda bm: (slab(bm, (0, 0, 0.6), (1.5, 3.5, 0.6)), slab(bm, (0, 0.25, 1.1), (1.34, 2.0, 0.62))),
              0xffffff, fuse=0.06, smooth=5, lump=0.015, decimate=0.06),
        piece(lambda bm: slab(bm, (0, 0.25, 1.12), (1.38, 2.06, 0.36)), GLASS, lump=0.004),  # window band
        piece(lambda bm: [slab(bm, (0, y, 0.42), (1.52, 0.1, 0.18)) for y in (-1.76, 1.76)], 0x6c757d, lump=0.004),  # bumpers
        piece(lambda bm: [disc(bm, (sx * 0.5, -1.77, 0.72), 0.11, 0.03) for sx in (-1, 1)], 0xfff3b0, lump=0),
        piece(lambda bm: [disc(bm, (sx * 0.55, 1.77, 0.75), 0.09, 0.03) for sx in (-1, 1)], 0xc1121f, lump=0),
        piece(lambda bm: wheels(bm, [(sx * 0.74, sy * 1.12, 0.3) for sx in (-1, 1) for sy in (-1, 1)], 0.3), TYREC, lump=0.004),
        piece(lambda bm: [disc(bm, (sx * 0.86, sy * 1.12, 0.3), 0.13, 0.04, 'X', 8) for sx in (-1, 1) for sy in (-1, 1)], 0xadb5bd, lump=0),
    ])
    # CNG auto-rickshaw: green tub, yellow canopy, driver up front
    add('auto', [
        piece(lambda bm: (ball(bm, (0, -0.95, 0.62), 1, (0.38, 0.5, 0.42), 12), slab(bm, (0, 0.35, 0.58), (1.3, 1.4, 0.62))),
              0x2b9348, fuse=0.05, smooth=5, lump=0.012, decimate=0.08),
        piece(lambda bm: (slab(bm, (0, 0.05, 1.78), (1.36, 2.0, 0.12)), slab(bm, (0, 1.02, 1.3), (1.3, 0.08, 0.95))),
              0xffd60a, fuse=0.04, smooth=3, lump=0.01, decimate=0.1),
        piece(lambda bm: (slab(bm, (0, -0.86, 1.36), (1.0, 0.05, 0.55)),
                          *[stick(bm, (sx * 0.64, -0.9, 0.9), (sx * 0.64, -0.9, 1.75), 0.03, 6) for sx in (-1, 1)]), GLASS, lump=0),
        piece(lambda bm: slab(bm, (0, 0.55, 1.0), (1.1, 0.5, 0.15)), 0x222222, lump=0.004),  # passenger bench
        piece(lambda bm: (slab(bm, (0, -0.35, 1.2), (0.4, 0.26, 0.5)),), 0xf1faee, fuse=0.03, smooth=3, lump=0.008, decimate=0.2),
        piece(lambda bm: ball(bm, (0, -0.37, 1.62), 0.15, (1, 0.95, 1.1), 10), SKIN2, lump=0.004),  # driver
        piece(lambda bm: ball(bm, (0, -0.35, 1.7), 0.155, (1.05, 1.05, 0.7), 10), HAIR2, lump=0.004),
        piece(lambda bm: wheels(bm, [(0, -1.12, 0.24), (-0.6, 0.55, 0.24), (0.6, 0.55, 0.24)], 0.24), TYREC, lump=0.004),
    ])
    # scooter (Activa) + rider
    add('scooter', [
        piece(lambda bm: (slab(bm, (0, 0.0, 0.36), (0.36, 0.9, 0.12)), slab(bm, (0, -0.55, 0.78), (0.44, 0.22, 0.8)),
                          ball(bm, (0, 0.38, 0.64), 1, (0.2, 0.42, 0.24), 12)), 0xffffff, fuse=0.04, smooth=4, lump=0.01, decimate=0.1),
        piece(lambda bm: slab(bm, (0, 0.32, 0.9), (0.3, 0.62, 0.1)), 0x222222, lump=0.004),  # seat
        piece(lambda bm: (stick(bm, (-0.32, -0.6, 1.2), (0.32, -0.6, 1.2), 0.03, 6),), 0x333333, lump=0),
        piece(lambda bm: disc(bm, (0, -0.67, 1.05), 0.08, 0.03), 0xfff3b0, lump=0),
        piece(lambda bm: wheels(bm, [(0, -0.68, 0.22), (0, 0.62, 0.22)], 0.22), TYREC, lump=0.004),
        *seated_rider(0.3, 0.95, -0.55, 1.2),
    ])
    # motorbike + helmeted rider
    add('bike', [
        piece(lambda bm: ball(bm, (0, -0.25, 0.95), 1, (0.2, 0.36, 0.17), 12), 0xc1121f, lump=0.008),  # tank
        piece(lambda bm: (slab(bm, (0, 0.0, 0.55), (0.28, 0.5, 0.32)),), 0x6c757d, fuse=0.03, smooth=3, lump=0.008, decimate=0.2),  # engine
        piece(lambda bm: (stick(bm, (0, -0.65, 1.05), (0, -0.75, 0.32), 0.04, 6), stick(bm, (0, 0.1, 0.8), (0, 0.72, 0.32), 0.04, 6),
                          stick(bm, (-0.36, -0.6, 1.12), (0.36, -0.6, 1.12), 0.03, 6)), 0x333333, lump=0),
        piece(lambda bm: slab(bm, (0, 0.3, 0.95), (0.28, 0.6, 0.1)), 0x222222, lump=0.004),
        piece(lambda bm: disc(bm, (0, -0.72, 1.0), 0.09, 0.03), 0xfff3b0, lump=0),
        piece(lambda bm: wheels(bm, [(0, -0.75, 0.32), (0, 0.72, 0.32)], 0.32), TYREC, lump=0.004),
        *seated_rider(0.32, 1.0, -0.6, 1.12, helmet=True),
    ])

    # pedestrians, two stride poses each (game alternates them on twos). Clothes white → tinted per person.
    def man(st):  # st = +1 / -1: which leg is forward
        return [
            piece(lambda bm: [stick(bm, (sx * 0.13, 0, 1.0), (sx * 0.13, -sx * st * 0.22, 0.12), 0.1, 6) for sx in (-1, 1)],
                  0xf1faee, lump=0.004),  # pyjama legs
            piece(lambda bm: [ball(bm, (sx * 0.13, -sx * st * 0.22 - 0.06, 0.07), 0.1, (0.9, 1.4, 0.6), 8) for sx in (-1, 1)],
                  0x5a3a28, lump=0.003),
            piece(lambda bm: (slab(bm, (0, 0, 1.45), (0.55, 0.32, 0.95)), ball(bm, (0, 0, 1.05), 0.3, (1.05, 0.7, 0.3), 10)),
                  0xffffff, fuse=0.03, smooth=5, lump=0.01, decimate=0.12),  # kurta (tinted)
            piece(lambda bm: [stick(bm, (sx * 0.34, 0, 1.8), (sx * 0.38, sx * st * 0.18, 1.2), 0.075, 6) for sx in (-1, 1)],
                  0xffffff, lump=0.004),  # arms swing opposite the legs
            piece(lambda bm: [ball(bm, (sx * 0.38, sx * st * 0.18, 1.12), 0.07, seg=8) for sx in (-1, 1)], SKIN2, lump=0.003),
            piece(lambda bm: ball(bm, (0, 0, 2.15), 0.24, (1, 0.95, 1.12), 12), SKIN2, lump=0.006),
            piece(lambda bm: [disc(bm, (sx * 0.08, -0.235, 2.2), 0.035, 0.015) for sx in (-1, 1)], 0x111111, lump=0),
            piece(lambda bm: stick(bm, (-0.1, -0.235, 2.06), (0.1, -0.235, 2.06), 0.025, 6), HAIR2, lump=0),  # Kutchi moustache
            piece(lambda bm: (ball(bm, (0, 0.02, 2.36), 0.27, (1.08, 1.08, 0.62), 12), ball(bm, (0.2, 0.12, 2.4), 0.09, seg=8)),
                  0xd62828, lump=0.008),  # pagdi
        ]

    def woman(st):
        return [
            piece(lambda bm: bmesh.ops.create_cone(bm, cap_ends=True, segments=12, radius1=0.42 + 0.04 * st, radius2=0.28,
                                                   depth=1.12, matrix=Matrix.Translation((0, -0.03 * st, 0.66))),
                  0xffffff, lump=0.012),  # sari skirt swings a little
            piece(lambda bm: [ball(bm, (sx * 0.12, -0.3 - (0.08 if sx == st else 0), 0.07), 0.08, (0.9, 1.3, 0.6), 8)
                              for sx in (-1, 1)], 0x8b5a2b, lump=0.003),  # feet peeking out
            piece(lambda bm: (slab(bm, (0, 0, 1.5), (0.46, 0.28, 0.6)),), 0xffffff, fuse=0.03, smooth=4, lump=0.01, decimate=0.15),
            piece(lambda bm: stick(bm, (-0.22, -0.1, 1.82), (0.24, 0.12, 1.15), 0.07, 6), 0xffd166, lump=0.004),  # pallu sash
            piece(lambda bm: [stick(bm, (sx * 0.28, 0, 1.75), (sx * 0.34, sx * st * 0.16, 1.2), 0.065, 6) for sx in (-1, 1)],
                  SKIN2, lump=0.004),
            piece(lambda bm: ball(bm, (0, 0, 2.08), 0.22, (1, 0.95, 1.12), 12), SKIN2, lump=0.006),
            piece(lambda bm: [disc(bm, (sx * 0.075, -0.215, 2.12), 0.032, 0.015) for sx in (-1, 1)], 0x111111, lump=0),
            piece(lambda bm: disc(bm, (0, -0.22, 2.2), 0.02, 0.01), 0xc1121f, lump=0),  # bindi
            piece(lambda bm: ball(bm, (0, 0.1, 2.2), 0.25, (1.08, 1.0, 0.95), 12), 0xffd166, lump=0.008),  # pallu over the back of the head
        ]
    for st, tag in ((1, 'a'), (-1, 'b')):
        add(f'man_{tag}', man(st))
        add(f'woman_{tag}', woman(st))
    for o in objs:
        bake_ao([o], reach=0.4)
    export('traffic', objs)


# ======================= MARKET: street stalls, goods, shopkeepers, handcarts, resting cows =======================
# Placed in-game at the real shops from the scraped places (lat/lon). Front of a stall faces -Y (→ +Z in game).
def market():
    reset()
    objs = []
    add = lambda name, meshes: objs.append(part(name, meshes))
    WOOD, DARKWOOD = 0xa0673a, 0x6b4226
    # stall: wooden counter + 4 posts + sloping awning (awning is WHITE → tinted per shop type in-game)
    add('stall', [
        piece(lambda bm: slab(bm, (0, 0, 0.45), (2.0, 0.9, 0.9)), WOOD, fuse=0.05, smooth=3, lump=0.015, decimate=0.06),
        piece(lambda bm: [stick(bm, (sx * 0.95, sy * 0.42, 0.9), (sx * 0.95, sy * 0.42, 2.35 if sy > 0 else 2.15), 0.04, 6)
                          for sx in (-1, 1) for sy in (-1, 1)], DARKWOOD, lump=0.004),
        piece(lambda bm: bmesh.ops.create_cube(bm, size=1, matrix=Matrix.Translation((0, -0.05, 2.28))
                                               @ Matrix.Rotation(-0.22, 4, 'X') @ Matrix.Diagonal((2.3, 1.35, 0.06, 1))),
              0xffffff, lump=0.01),
        piece(lambda bm: [ball(bm, (x, -0.72, 2.13), 0.05, (1, 1, 1.5), 6) for x in [-1.05 + i * 0.3 for i in range(8)]],
              0xffffff, lump=0.003),  # awning fringe
    ])
    # goods sit on the counter top (z 0.9)
    def fruit(bm):
        for i, (x, col) in enumerate([(-0.6, 0), (0, 1), (0.6, 2)]):
            slab(bm, (x, -0.05, 0.98), (0.5, 0.6, 0.16))
    add('goods_fruit', [
        piece(fruit, 0x8b5a2b, lump=0.006),  # crates
        *[piece(lambda bm, x=x: [ball(bm, (x + dx, -0.05 + dy, 1.13), 0.08, seg=6) for dx in (-0.14, 0, 0.14) for dy in (-0.18, 0, 0.18)],
                col, lump=0.004) for x, col in [(-0.6, 0xff8c1a), (0, 0xd62828), (0.6, 0x55a630)]],  # oranges, tomatoes, limes
    ])
    add('goods_food', [
        piece(lambda bm: (bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=0.28, radius2=0.2, depth=0.18,
                                                matrix=Matrix.Translation((-0.45, -0.05, 1.0))),
                          bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=0.16, radius2=0.16, depth=0.3,
                                                matrix=Matrix.Translation((0.45, -0.05, 1.05)))), 0xc9d1d9, lump=0.006),  # kadai + tea kettle
        piece(lambda bm: stick(bm, (0.6, -0.05, 1.12), (0.75, -0.2, 1.18), 0.03, 6), 0xc9d1d9, lump=0),  # spout
        piece(lambda bm: [bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=0.035, radius2=0.045, depth=0.09,
                                                matrix=Matrix.Translation((0.05 + i * 0.1, -0.3, 0.95))) for i in range(4)],
              0xfff3b0, lump=0),  # glasses of chai
        piece(lambda bm: [ball(bm, (-0.45 + dx, -0.05 + dy, 1.12), 0.07, (1, 1, 0.5), 6) for dx in (-0.1, 0.1) for dy in (-0.08, 0.08)],
              0xe9a03b, lump=0.003),  # fritters in the kadai
    ])
    add('goods_shop', [
        piece(lambda bm: [slab(bm, (x, 0.05, 0.9 + h / 2), (0.32, 0.4, h)) for x, h in [(-0.7, 0.3), (-0.35, 0.45), (0.0, 0.25), (0.35, 0.38), (0.7, 0.3)]],
              0xffffff, lump=0.008),  # boxes of goods (tinted)
        piece(lambda bm: [slab(bm, (x, -0.55, 1.75), (0.22, 0.03, 0.45)) for x in (-0.7, -0.25, 0.2, 0.65)], 0xe63946, lump=0.004),  # hanging packets
        piece(lambda bm: [slab(bm, (x, -0.55, 1.75), (0.22, 0.03, 0.45)) for x in (-0.48, -0.02, 0.43)], 0xffd166, lump=0.004),
    ])
    # shopkeeper standing behind the counter (cheap: ~400 tris), kurta WHITE → tinted
    add('vendor', [
        piece(lambda bm: (slab(bm, (0, 0.75, 1.35), (0.5, 0.3, 0.8)),), 0xffffff, fuse=0.04, smooth=3, lump=0.01, decimate=0.08),
        piece(lambda bm: [stick(bm, (sx * 0.3, 0.75, 1.65), (sx * 0.28, 0.35, 1.05), 0.065, 5) for sx in (-1, 1)], 0xffffff, lump=0.003),
        piece(lambda bm: ball(bm, (0, 0.75, 1.98), 0.22, (1, 0.95, 1.12), 8), SKIN2, lump=0.004),
        piece(lambda bm: [disc(bm, (sx * 0.07, 0.535, 2.02), 0.03, 0.012, 'Y', 6) for sx in (-1, 1)], 0x111111, lump=0),
        piece(lambda bm: ball(bm, (0, 0.77, 2.15), 0.2, (1.05, 1.05, 0.55), 8), 0xf1faee, lump=0.004),  # Gandhi topi / cap
    ])
    # handcart (lari): flat bed, two big wheels, a push handle and a colourful umbrella
    add('lari', [
        piece(lambda bm: slab(bm, (0, 0, 0.85), (1.1, 1.9, 0.12)), WOOD, lump=0.008),
        piece(lambda bm: [disc(bm, (sx * 0.6, 0.1, 0.42), 0.42, 0.08, 'X', 12) for sx in (-1, 1)], DARKWOOD, lump=0.004),
        piece(lambda bm: (stick(bm, (-0.4, 0.95, 0.9), (-0.45, 1.5, 1.0), 0.03, 6), stick(bm, (0.4, 0.95, 0.9), (0.45, 1.5, 1.0), 0.03, 6),
                          stick(bm, (-0.45, 1.5, 1.0), (0.45, 1.5, 1.0), 0.03, 6), stick(bm, (0, 0, 0.9), (0, 0, 2.3), 0.025, 6)),
              DARKWOOD, lump=0),
        piece(lambda bm: bmesh.ops.create_cone(bm, cap_ends=False, segments=8, radius1=0.95, radius2=0.05, depth=0.4,
                                               matrix=Matrix.Translation((0, 0, 2.35))), 0xffffff, lump=0.01),  # umbrella (tinted)
        *[piece(lambda bm, y=y: [ball(bm, (dx, y + dy, 0.99), 0.09, seg=6) for dx in (-0.3, -0.1, 0.1, 0.3) for dy in (-0.15, 0.15)],
                col, lump=0.004) for y, col in [(-0.55, 0xffd60a), (0.0, 0xff8c1a), (0.5, 0x55a630)]],  # bananas, mangoes, guavas
    ])
    # a cow resting on the road, legs folded (white → tinted like the walking cows)
    add('cow_lie', [
        piece(lambda bm: (ball(bm, (0, 0.05, 0.55), 1, (0.55, 1.0, 0.45), 20), ball(bm, (0, -0.5, 0.95), 0.28, (0.9, 1, 1), 12),
                          stick(bm, (0, -0.85, 0.75), (0, -1.15, 0.85), 0.24, 10), ball(bm, (0, -1.35, 0.8), 1, (0.22, 0.3, 0.23), 12),
                          *[ball(bm, (sx * 0.45, sy * 0.55, 0.18), 1, (0.18, 0.45, 0.15), 8) for sx in (-1, 1) for sy in (-1, 1)]),
              0xffffff, fuse=0.05, smooth=6, lump=0.02, decimate=0.06),
        piece(lambda bm: ball(bm, (0, -1.6, 0.68), 0.15, (1, 0.9, 0.85), 8), 0xcfcfcf, lump=0.005),
        piece(lambda bm: [stick(bm, (sx * 0.1, -1.3, 1.0), (sx * 0.3, -1.2, 1.3), 0.04, 6) for sx in (-1, 1)], 0xe9d8a6, lump=0.003),
        piece(lambda bm: [disc(bm, (sx * 0.225, -1.42, 0.86), 0.04, 0.02, 'X', 6) for sx in (-1, 1)], 0x111111, lump=0),
    ])
    for o in objs:
        bake_ao([o], reach=0.4)
    export('market', objs)


player()
cow()
camel()
chhakdo()
kit()
traffic()
market()
