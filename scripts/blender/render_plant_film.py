"""Render the illustrative processing-campus fly-over used by the Cinema "Film" overlay.

Run headless:
  blender -b --factory-startup -P scripts/blender/render_plant_film.py -- frames_dir        # PNG sequence
  python scripts/blender/encode_film.py frames_dir public/film/plant-flythrough.mp4        # H.264 MP4
  blender -b --factory-startup -P scripts/blender/render_plant_film.py -- out.png 60       # one frame

The layout mirrors src/lib/deck/mine-scene.ts (Three.js x,z -> Blender x,-z) and reuses the GLB models in
public/models/blender. It is an illustrative render of the conceptual campus, not site footage.
"""
import math
import os
import sys

import bpy
import bmesh
from mathutils import Vector

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(ARGS[0] if ARGS else "tmp-review/film-frames")
STILL = int(ARGS[1]) if len(ARGS) > 1 else None
MODELS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "public", "models", "blender")

FPS = 24
SECONDS = 7
FRAMES = FPS * SECONDS
WIDTH, HEIGHT = 1280, 720

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def srgb(hex_value):
    def lin(c):
        c /= 255.0
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (lin((hex_value >> 16) & 255), lin((hex_value >> 8) & 255), lin(hex_value & 255), 1.0)


def material(name, color, rough=0.7, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = srgb(color)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    return m


MATS = {
    "ground": material("Grass", 0x3b5535, 0.95),
    "pad": material("Concrete pad", 0x8d8b82, 0.9),
    "road": material("Service road", 0x4a4f4d, 0.85),
    "wall": material("Cladding", 0x8a948f, 0.55, 0.35),
    "roof": material("Roof", 0x3a6f86, 0.45, 0.4),
    "steel": material("Steel", 0x9aa3a6, 0.4, 0.7),
}


def to_blender(x, z):
    """Three.js ground (x, z) -> Blender (x, y)."""
    return x, -z


def box(name, size, loc, mat):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.scale = size
    obj.location = loc
    obj.data.materials.append(mat)
    scene.collection.objects.link(obj)
    return obj


def shed(name, x, z, w, d, h):
    """Gable-roofed process shed: walls, a ridge roof along x, and roller-door bays on the south face."""
    bx, by = to_blender(x, z)
    wall_h = h * 0.78
    box(f"{name} walls", (w, d, wall_h), (bx, by, wall_h / 2), MATS["wall"])
    rise = h - wall_h
    mesh = bpy.data.meshes.new(f"{name} roof")
    bm = bmesh.new()
    hw, hd = w / 2 + 0.6, d / 2 + 0.8
    v = [bm.verts.new(p) for p in (
        (-hw, -hd, 0), (hw, -hd, 0), (hw, hd, 0), (-hw, hd, 0), (-hw, 0, rise), (hw, 0, rise))]
    bm.faces.new((v[0], v[1], v[5], v[4]))
    bm.faces.new((v[2], v[3], v[4], v[5]))
    bm.faces.new((v[0], v[4], v[3]))
    bm.faces.new((v[1], v[2], v[5]))
    bm.faces.new((v[0], v[3], v[2], v[1]))
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    roof = bpy.data.objects.new(f"{name} roof", mesh)
    roof.location = (bx, by, wall_h)
    roof.data.materials.append(MATS["roof"])
    scene.collection.objects.link(roof)
    bays = max(3, min(7, round(w / 16)))
    for i in range(bays):
        door = bpy.data.objects.new(f"{name} door", bpy.data.meshes.new(f"{name} door"))
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bm.to_mesh(door.data)
        bm.free()
        door.scale = (w / bays * 0.45, 0.3, wall_h * 0.55)
        door.location = (bx - w / 2 + (i + 0.5) * w / bays, by - d / 2 - 0.1, wall_h * 0.3)
        door.data.materials.append(MATS["steel"])
        scene.collection.objects.link(door)


# ----------------------------------------------------------------- models

_SOURCES = {}


def source(model_id):
    if model_id in _SOURCES:
        return _SOURCES[model_id]
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(MODELS, f"{model_id}.glb"))
    new = [o for o in bpy.data.objects if o not in before and o.type == "MESH"]
    obj = new[0]
    for extra in set(bpy.data.objects) - before - {obj}:
        bpy.data.objects.remove(extra)
    obj.parent = None
    obj.hide_render = True
    obj.hide_viewport = True
    _SOURCES[model_id] = obj
    return obj


def place(model_id, x, z, scale=1.0, rot_y=0.0, y=0.0):
    src = source(model_id)
    obj = src.copy()
    obj.data = src.data
    bx, by = to_blender(x, z)
    obj.location = (bx, by, y)
    obj.rotation_euler = (0, 0, rot_y)
    obj.scale = (scale, scale, scale)
    obj.hide_render = False
    obj.hide_viewport = False
    scene.collection.objects.link(obj)
    return obj


# ------------------------------------------------------------------ layout

# Surroundings: grass, a broad concrete pad, and the access road along the south edge.
box("Terrain", (1400, 1200, 2), (0, 0, -1.2), MATS["ground"])
box("Site pad", (520, 520, 0.6), (10, -40, -0.1), MATS["pad"])
box("Access road", (700, 14, 0.7), (10, -300, -0.05), MATS["road"])
box("Access spur", (14, 70, 0.7), (-20, -272, -0.05), MATS["road"])

shed("ROM & crushing", -88, -16, 72, 58, 30)
shed("Milling", -30, -18, 48, 45, 27)
shed("Flotation", 40, -36, 88, 60, 24)
shed("Dewatering", 83, 44, 75, 45, 25)
shed("Workshop", -37, 57, 48, 28, 16)
shed("Electrical kiosk", -106, -58, 24, 16, 11)
shed("Blending hall", -85, -109, 116, 40, 32)
shed("Product storage", 100, 110, 166, 40, 29)
shed("Maintenance hall", -157, 102, 58, 48, 22)

place("thickener", 103, -31)
place("thickener", 164, -84, 23 / 17, math.pi / 3)
place("filter_press", 68, 44)
for i in range(5):
    place("bulk_bag_stack", 92 + i * 8, 51, y=0.3)
for i in range(3):
    place("process_tank", -5 + i * 17, 58)
for i in range(3):
    place("transformer", -82 + i * 9, -58, y=0.3)
for i in range(3):
    place("flotation_cell", 5 + i * 17, -103)
for i in range(4):
    place("shipping_container", 144 + i * 12, 47, y=0.3)
place("admin_lab_building", -20, 194)
place("heavy_vehicle_workshop", -155, 194)
place("pickup_truck", -190, 232, 1.8, math.pi / 2, y=0.3)
place("pickup_truck", -124, 232, 1.8, math.pi / 2 + 0.12, y=0.3)
place("fuel_tank", -60, 140, 1.0, math.pi / 2)
place("light_tower", -140, 100, 1.6, 0.6)
place("light_tower", 150, 110, 1.6, -0.8)
for x in (-95, -30):
    place("power_pylon", x, -96)
for dx in (-25, 15):
    place("haul_truck", dx, 160 - 40, 1.0, math.pi / 2)

# ----------------------------------------------------------------- lighting

world = bpy.data.worlds.new("Sky")
world.use_nodes = True
scene.world = world
nodes, links = world.node_tree.nodes, world.node_tree.links
nodes.clear()
sky = nodes.new("ShaderNodeTexSky")
sky.sky_type = "MULTIPLE_SCATTERING"
sky.sun_elevation = math.radians(16)
sky.sun_rotation = math.radians(210)
sky.altitude = 700
sky.air_density = 1.4
sky.aerosol_density = 2.2
bg = nodes.new("ShaderNodeBackground")
bg.inputs["Strength"].default_value = 0.7
out = nodes.new("ShaderNodeOutputWorld")
links.new(sky.outputs["Color"], bg.inputs["Color"])
links.new(bg.outputs["Background"], out.inputs["Surface"])

sun = bpy.data.lights.new("Sun", "SUN")
sun.energy = 3.2
sun.angle = math.radians(1.4)
sun.color = (1.0, 0.86, 0.68)
sun_obj = bpy.data.objects.new("Sun", sun)
sun_obj.rotation_euler = (math.radians(74), 0, math.radians(30))
scene.collection.objects.link(sun_obj)

# ------------------------------------------------------------------- camera

cam_data = bpy.data.cameras.new("Camera")
cam_data.lens = 34
cam_data.dof.use_dof = True
cam_data.dof.aperture_fstop = 9.0
cam = bpy.data.objects.new("Camera", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
target = bpy.data.objects.new("Target", None)
target.location = (10, -35, 10)
scene.collection.objects.link(target)
track = cam.constraints.new("TRACK_TO")
track.target = target
track.track_axis = "TRACK_NEGATIVE_Z"
track.up_axis = "UP_Y"
cam_data.dof.focus_object = target

keys = 8
for k in range(keys + 1):
    t = k / keys
    angle = math.radians(215 + 150 * t)
    radius = 360 - 120 * math.sin(t * math.pi)
    height = 150 - 105 * t + 28 * math.sin(t * math.pi)
    cam.location = (10 + math.cos(angle) * radius, -35 + math.sin(angle) * radius, height)
    cam.keyframe_insert("location", frame=1 + round(t * (FRAMES - 1)))
if cam.animation_data:
    for fc in cam.animation_data.action.fcurves if hasattr(cam.animation_data.action, "fcurves") else []:
        for kp in fc.keyframe_points:
            kp.interpolation = "BEZIER"

# ------------------------------------------------------------------- render

scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x = WIDTH
scene.render.resolution_y = HEIGHT
scene.render.fps = FPS
scene.frame_start = 1
scene.frame_end = FRAMES
scene.view_settings.view_transform = "AgX"
scene.view_settings.exposure = -2.4
try:
    scene.view_settings.look = "AgX - Medium High Contrast"
except TypeError:
    pass
try:
    scene.eevee.taa_render_samples = 48
except Exception:
    pass

if STILL is not None:
    scene.frame_set(STILL)
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = OUT
    bpy.ops.render.render(write_still=True)
else:
    # This Blender build has no video encoder: write numbered PNG frames; encode_film.py turns them into MP4.
    os.makedirs(OUT, exist_ok=True)
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = os.path.join(OUT, "f_")
    bpy.ops.render.render(animation=True)
print(f"[film] wrote {OUT}")
