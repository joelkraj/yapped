"""Render the puppet for its seat in the studio: from the chest up, no background, mouth shut and mouth open.

Run:  blender --background <gremlin-jaw.blend> --python seat.py -- <out folder> [pose name]
The pictures are named the way the avatar animation expects: <pose>-closed.png and <pose>-open.png.
"""
import bpy, sys, math, os
from mathutils import Vector

args = sys.argv[sys.argv.index('--') + 1:]
out = args[0]
pose = args[1] if len(args) > 1 else 'smug'
os.makedirs(out, exist_ok=True)

scene = bpy.context.scene
for engine in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'):
    try:
        scene.render.engine = engine
        break
    except Exception:
        pass
scene.render.film_transparent = True
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'
scene.render.resolution_x, scene.render.resolution_y = 1000, 1000

# The studio's light: bright, soft and white from the front, with a little lime from behind (its neon ring).
for o in [o for o in bpy.data.objects if o.type == 'LIGHT']:
    bpy.data.objects.remove(o)
world = scene.world or bpy.data.worlds.new('World')
scene.world = world
world.use_nodes = True
world.node_tree.nodes['Background'].inputs[0].default_value = (1, 1, 1, 1)
world.node_tree.nodes['Background'].inputs[1].default_value = 0.55

def light(name, kind, energy, colour, loc, size=2.0):
    data = bpy.data.lights.new(name, kind)
    data.energy = energy
    data.color = colour
    if kind == 'AREA':
        data.size = size
    o = bpy.data.objects.new(name, data)
    o.location = loc
    o.rotation_euler = (Vector((0, 0, 0.15)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    scene.collection.objects.link(o)

light('Key', 'AREA', 260, (1, 0.98, 0.95), (-1.2, -2.6, 1.3), 2.4)
light('Fill', 'AREA', 120, (0.95, 0.97, 1), (1.6, -2.2, 0.5), 2.4)
light('Rim', 'AREA', 160, (0.6, 1, 0.3), (0.6, 2.2, 1.2), 1.5)

# It sits a little turned towards the other chair, which is on its right (the left of the picture).
root = bpy.data.objects.new('Seat', None)
scene.collection.objects.link(root)
for o in list(bpy.data.objects):
    if o.parent is None and o not in (root, scene.camera) and o.type in ('MESH', 'EMPTY') and o.name != 'Seat':
        o.parent = root
root.rotation_euler = (0, 0, math.radians(-14))

cam = scene.camera
cam.data.lens = 85
cam.location = (0, -3.4, 0.16)
cam.rotation_euler = (Vector((0, 0, 0.13)) - cam.location).to_track_quat('-Z', 'Y').to_euler()

hinge = bpy.data.objects['JawHinge']
for name, opening in (('closed', 0), ('open', 20)):
    hinge.rotation_euler = (math.radians(opening), 0, 0)
    scene.render.filepath = os.path.join(out, f'{pose}-{name}.png')
    bpy.ops.render.render(write_still=True)
print('DONE')
