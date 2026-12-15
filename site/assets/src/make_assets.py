# Builds the site's 3D models headless:  blender -b -P site/assets/src/make_assets.py
# Output: site/assets/models/{igloo,ice,iceberg}.glb  (geometry only; the page sets materials)
import bpy, bmesh, math, random, os
from mathutils import Vector

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'models')
os.makedirs(OUT, exist_ok=True)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def tex(name, kind, size, **kw):
    t = bpy.data.textures.new(name, kind)
    t.noise_scale = size
    for k, v in kw.items():
        setattr(t, k, v)
    return t


def mod(ob, kind, **kw):
    m = ob.modifiers.new(kind.lower(), kind)
    for k, v in kw.items():
        setattr(m, k, v)
    return m


def cube(name, sx, sy, sz):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    return ob


def chop(ob, cuts, rng, depth=(0.15, 0.4), keep_center=True):
    """Slice the mesh with random planes and throw away the outside: chipped, uneven ice faces."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    for _ in range(cuts):
        n = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1))).normalized()
        # distance from the centre along n to the current surface
        ext = max(v.co.dot(n) for v in bm.verts)
        co = n * ext * (1 - rng.uniform(*depth))
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=co, plane_no=n, clear_outer=True)
        edges = [e for e in bm.edges if e.is_boundary]
        if edges:
            bmesh.ops.holes_fill(bm, edges=edges, sides=0)
    bm.to_mesh(ob.data)
    bm.free()


def finish(ob, voxel, disp, ratio, smooth=True):
    """Remesh to an even grid, push it about with noise, then thin it out."""
    mod(ob, 'REMESH', mode='VOXEL', voxel_size=voxel)
    for t, s, mid in disp:
        mod(ob, 'DISPLACE', texture=t, strength=s, mid_level=mid, texture_coords='GLOBAL')
    mod(ob, 'DECIMATE', ratio=ratio)
    bpy.context.view_layer.objects.active = ob
    for m in list(ob.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)
    if smooth:
        for p in ob.data.polygons:
            p.use_smooth = True


def export(path):
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_apply=True,
                              export_materials='NONE', export_yup=True, export_normals=True)
    print('wrote', path, os.path.getsize(path) // 1024, 'KB')


# ---------- igloo blocks: packed-snow bricks, lumpy, soft edges ----------
reset()
rng = random.Random(7)
clouds = tex('snowC', 'CLOUDS', 0.18, noise_depth=3)
fine = tex('snowF', 'CLOUDS', 0.035, noise_depth=2)
gouge = tex('snowG', 'VORONOI', 0.07, distance_metric='DISTANCE_SQUARED')
for i in range(6):
    # x along the course, z up, y the wall thickness (exported y-up: z->y, y->-z)
    # cut snow bricks: crisp edges with a small bevel, faces a little off-true, a chipped corner or two
    ob = cube('block_%d' % i, 0.60 * rng.uniform(0.95, 1.05), 0.34, 0.36 * rng.uniform(0.96, 1.04))
    chop(ob, 6, rng, depth=(0.0, 0.07))
    mod(ob, 'BEVEL', width=0.04, segments=3, limit_method='ANGLE')
    clouds_i = clouds.copy(); clouds_i.noise_scale = 0.1 + 0.03 * i
    ob.location = (i * 2.0, 0, 0)
    # lumpy faces, chisel gouges, worn corners: hand-cut snow, not machined
    finish(ob, 0.009, [(clouds_i, 0.03, 0.5), (gouge, -0.014, 0.0), (fine, 0.006, 0.5)], 0.2)
    ob.location = (0, 0, 0)
bpy.ops.object.select_all(action='SELECT')
export(os.path.join(OUT, 'igloo.glb'))

# ---------- ice: floating chunks (rough, faceted) and boards (flat front, chipped edges) ----------
reset()
rng = random.Random(11)
vor = tex('iceV', 'VORONOI', 0.3, distance_metric='DISTANCE', noise_intensity=1.0)
vorS = tex('iceVs', 'VORONOI', 0.07)
cl = tex('iceC', 'CLOUDS', 0.5, noise_depth=2)
for i in range(4):
    ob = cube('chunk_%d' % i, 1.25, 0.9, 1.9)   # roughly the old 1.24 x 1.9 x 0.84 block
    chop(ob, 20, rng, depth=(0.08, 0.4))
    ob.location = (i * 6.0, 0, 0)   # global noise coords: each chunk gets its own pattern
    finish(ob, 0.02, [(cl, 0.07, 0.5), (vor, -0.14, 0.0), (vorS, -0.045, 0.0)], 0.12)
    ob.location = (0, 0, 0)
for i, (w, h) in enumerate([(2.6, 1.1), (2.9, 0.62), (2.6, 2.0), (1.2, 1.3)]):
    ob = cube('board_%d' % i, w, 0.34, h)
    chop(ob, 16, rng, depth=(0.02, 0.16))   # nicks the corners and edges, front stays flat enough to read
    ob.location = (i * 6.0, 9.0, 0)
    finish(ob, 0.02, [(cl, 0.06, 0.5), (vorS, -0.03, 0.0)], 0.12)
    ob.location = (0, 0, 0)
bpy.ops.object.select_all(action='SELECT')
export(os.path.join(OUT, 'ice.glb'))

# ---------- iceberg: a small peaked tip above the water, a big tapering mass below, split at the waterline ----------
reset()
rng = random.Random(5)
parts = []
for k, (x, y, z, sx, sy, sz, cuts, dep) in enumerate([
        (0, 0, -6.0, 8.0, 6.5, 13.5, 14, (0.05, 0.3)),                                     # the mass under water
        (-0.8, 0.2, 0.2, 4.6, 3.6, 2.8, 10, (0.1, 0.4)),                                    # the shoulder at the waterline
        (0.9, 0.1, 1.2, 1.9, 1.7, 3.2, 12, (0.15, 0.55)), (-1.5, -0.2, 1.0, 1.4, 1.3, 2.4, 12, (0.15, 0.55)),
        (2.2, 0.3, 0.6, 1.3, 1.2, 1.9, 10, (0.15, 0.5))]):                                 # peaks
    ob = cube('bp%d' % k, sx, sy, sz)
    chop(ob, cuts, rng, depth=dep)
    if k == 0:   # taper toward the bottom
        for v in ob.data.vertices:
            f = 0.45 + 0.55 * min(1.0, max(0.0, (v.co.z + sz / 2) / sz)) ** 0.7
            v.co.x *= f; v.co.y *= f
    ob.location = (x, y, z)
    parts.append(ob)
bpy.ops.object.select_all(action='DESELECT')
for p in parts:
    p.select_set(True)
bpy.context.view_layer.objects.active = parts[0]
bpy.ops.object.join()
berg = bpy.context.active_object
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
# noise stretched along z: vertical melt streaks
stretch = bpy.data.objects.new('stretch', None); bpy.context.collection.objects.link(stretch)
stretch.scale = (1, 1, 7)
vor = tex('bergV', 'VORONOI', 0.9)
big = tex('bergC', 'CLOUDS', 1.4, noise_depth=3)
streak = tex('bergS', 'CLOUDS', 0.35, noise_depth=2)
mod(berg, 'REMESH', mode='VOXEL', voxel_size=0.12)
mod(berg, 'DISPLACE', texture=big, strength=0.8, mid_level=0.5, texture_coords='GLOBAL')
mod(berg, 'DISPLACE', texture=streak, strength=0.35, mid_level=0.5, texture_coords='OBJECT', texture_coords_object=stretch)
mod(berg, 'DISPLACE', texture=vor, strength=-0.25, mid_level=0.0, texture_coords='GLOBAL')
mod(berg, 'DECIMATE', ratio=0.3)
bpy.context.view_layer.objects.active = berg
for m in list(berg.modifiers):
    bpy.ops.object.modifier_apply(modifier=m.name)
for p in berg.data.polygons:
    p.use_smooth = True
bpy.data.objects.remove(stretch)
# split at z = 0 (the waterline) into two objects
top = berg.copy(); top.data = berg.data.copy(); bpy.context.collection.objects.link(top)
for ob, outer in ((berg, True), (top, False)):
    bm = bmesh.new(); bm.from_mesh(ob.data)
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, 0, 0), plane_no=(0, 0, 1), clear_outer=outer, clear_inner=not outer)
    bm.to_mesh(ob.data); bm.free()
berg.name = 'berg_below'; top.name = 'berg_above'
bpy.ops.object.select_all(action='SELECT')
export(os.path.join(OUT, 'iceberg.glb'))
