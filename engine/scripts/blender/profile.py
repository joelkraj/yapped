import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=r"C:\Users\Yeyian PC\yapped\lab\out\3d\gremlin-puppet.glb")
o = next(o for o in bpy.data.objects if o.type == 'MESH')
vs = [o.matrix_world @ v.co for v in o.data.vertices]
import collections
front = collections.defaultdict(lambda: 9.0); back = collections.defaultdict(lambda: -9.0); width = collections.defaultdict(float)
for v in vs:
    k = round(v.z / 0.02)
    if abs(v.x) < 0.06:
        front[k] = min(front[k], v.y); back[k] = max(back[k], v.y)
    if v.y < 0.0: width[k] = max(width[k], abs(v.x))
for k in sorted(front, reverse=True):
    if -0.2 <= k * 0.02 <= 0.5: print('PROFILE z=%+.2f front_y=%+.3f back_y=%+.3f halfwidth_front=%.3f' % (k * 0.02, front[k], back[k], width[k]))
