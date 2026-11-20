"""Cut a hinged jaw into the puppet, the way a hand puppet's mouth works, and render it closed and open.

Run:  blender --background --python jaw.py -- <in.glb> <out folder> [front_sign]
"""
import bpy, bmesh, sys, math, os
from mathutils import Vector, Matrix

args = sys.argv[sys.argv.index('--') + 1:]
src, out = args[0], args[1]
FRONT = float(args[2]) if len(args) > 2 else -1.0  # which way along y the face looks
os.makedirs(out, exist_ok=True)

# The mouth, in the model's own units (it is one unit tall, centred on the origin).
MOUTH_Z = 0.10       # the line of the lips
CHIN_Z = -0.005      # under the chin
HALF_W = 0.165       # half the mouth's width: inside the cheeks
HINGE_Y = 0.0        # how far back the jaw goes: about where the ears are
FACE_Y = -0.188      # where the face's surface is at the mouth (measured: see profile.py)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
head = next(o for o in bpy.data.objects if o.type == 'MESH')
bpy.context.view_layer.objects.active = head
head.select_set(True)
# The file's own nodes turn and scale the mesh: bake all of that in, so its points are where they look.
from mathutils import Matrix as _M
head.data.transform(head.matrix_world)
head.parent = None
head.matrix_world = _M.Identity(4)

def in_front(y):
    return (y * FRONT) > (HINGE_Y * FRONT) if FRONT > 0 else y < HINGE_Y

bm = bmesh.new()
bm.from_mesh(head.data)

def near(face, pad=0.03):
    c = face.calc_center_median()
    return abs(c.x) < HALF_W + pad and CHIN_Z - pad < c.z < MOUTH_Z + pad and (c.y < HINGE_Y + pad if FRONT < 0 else c.y > HINGE_Y - pad)

# Cut clean edges round the jaw: along the lips, under the chin, down each side and across the back.
for co, no in [((0, 0, MOUTH_Z), (0, 0, 1)), ((0, 0, CHIN_Z), (0, 0, 1)), ((HALF_W, 0, 0), (1, 0, 0)), ((-HALF_W, 0, 0), (1, 0, 0)), ((0, HINGE_Y, 0), (0, 1, 0))]:
    faces = [f for f in bm.faces if near(f)]
    geom = list({v for f in faces for v in f.verts}) + list({e for f in faces for e in f.edges}) + faces
    bmesh.ops.bisect_plane(bm, geom=geom, plane_co=Vector(co), plane_no=Vector(no), clear_inner=False, clear_outer=False)

def inside(face):
    c = face.calc_center_median()
    # (Not the headset's mic, which hangs in front of the mouth: it stays with the head.)
    return abs(c.x) < HALF_W and CHIN_Z < c.z < MOUTH_Z and (FACE_Y - 0.012 < c.y < HINGE_Y if FRONT < 0 else HINGE_Y < c.y < FACE_Y + 0.012)

jaw_faces = [f for f in bm.faces if inside(f)]
print('JAW faces', len(jaw_faces), 'of', len(bm.faces))
bmesh.ops.split(bm, geom=jaw_faces)
for f in bm.faces:
    f.select_set(inside(f))
bm.select_flush(True)
bm.to_mesh(head.data)
bm.free()

bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.separate(type='SELECTED')
bpy.ops.object.mode_set(mode='OBJECT')
jaw = next(o for o in bpy.data.objects if o.type == 'MESH' and o != head)
jaw.name, head.name = 'Jaw', 'Head'

def flat(name, colour):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (*colour, 1)
    bsdf.inputs['Roughness'].default_value = 0.95
    return m

inner = flat('MouthInside', (0.16, 0.02, 0.03))
tongue = flat('Tongue', (0.75, 0.18, 0.22))

def box(name, lo, hi, mat):
    bpy.ops.mesh.primitive_cube_add(size=1)
    o = bpy.context.active_object
    o.name = name
    o.scale = [(hi[i] - lo[i]) for i in range(3)]
    o.location = [(hi[i] + lo[i]) / 2 for i in range(3)]
    o.data.materials.append(mat)
    return o

face_y = FACE_Y
depth = abs(face_y - HINGE_Y)
back, front = (HINGE_Y, face_y + 0.035) if FRONT < 0 else (face_y - 0.035, HINGE_Y)
# The dark inside of the mouth, sitting in the head behind where the jaw was.
bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=32, ring_count=16)
cave = bpy.context.active_object
cave.name = 'MouthInside'
cave.scale = (HALF_W - 0.02, depth * 0.46, (MOUTH_Z - CHIN_Z) * 0.62)
cave.location = (0, (back + front) / 2 + (0.012 * (-1 if FRONT < 0 else 1)), (MOUTH_Z + CHIN_Z) / 2 + 0.012)
cave.data.materials.append(inner)
bpy.ops.object.shade_smooth()
# The jaw's own floor: a tongue-coloured plate just under the lip line, which moves with it.
plate = box('JawPlate', (-HALF_W + 0.03, min(back, front) + 0.02, MOUTH_Z - 0.03), (HALF_W - 0.03, max(back, front) - 0.03, MOUTH_Z - 0.022), tongue)

# The hinge: an empty at the back of the mouth, on the lip line. Turning it opens the jaw.
hinge = bpy.data.objects.new('JawHinge', None)
bpy.context.scene.collection.objects.link(hinge)
hinge.location = (0, HINGE_Y, MOUTH_Z)
bpy.context.view_layer.update()  # so the hinge knows where it is before things are hung on it
for o in (jaw, plate):
    o.parent = hinge
    o.matrix_parent_inverse = hinge.matrix_world.inverted()

# Somewhere to look from, and light to see by.
scene = bpy.context.scene
for engine in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'):
    try:
        scene.render.engine = engine
        break
    except Exception:
        pass
scene.render.resolution_x, scene.render.resolution_y = 640, 720
scene.render.film_transparent = False
world = bpy.data.worlds.new('World')
world.use_nodes = True
world.node_tree.nodes['Background'].inputs[0].default_value = (0.23, 0.17, 0.42, 1)
world.node_tree.nodes['Background'].inputs[1].default_value = 0.9
scene.world = world
sun = bpy.data.objects.new('Sun', bpy.data.lights.new('Sun', 'SUN'))
sun.data.energy = 3.0
sun.rotation_euler = (math.radians(55), 0, math.radians(-25 if FRONT < 0 else 155))
scene.collection.objects.link(sun)
cam = bpy.data.objects.new('Cam', bpy.data.cameras.new('Cam'))
cam.data.lens = 70
scene.collection.objects.link(cam)
scene.camera = cam

def look(angle_deg, name, opening):
    hinge.rotation_euler = (math.radians(opening) * (1 if FRONT < 0 else -1), 0, 0)
    a = math.radians(angle_deg)
    r = 2.6
    cam.location = (r * math.sin(a), FRONT * r * math.cos(a), 0.12)
    direction = Vector((0, 0, 0.08)) - cam.location
    cam.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    scene.render.filepath = os.path.join(out, name)
    bpy.ops.render.render(write_still=True)

for opening in (0, 12, 26):
    look(0, f'front-{opening}.png', opening)
    look(38, f'side-{opening}.png', opening)
hinge.rotation_euler = (0, 0, 0)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, 'gremlin-jaw.blend'))
print('DONE')
