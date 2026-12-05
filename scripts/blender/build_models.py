"""Generate the deck's illustrative equipment models as glTF binaries.

Run headless:  blender -b --factory-startup -P scripts/blender/build_models.py -- public/models/blender

Conventions (match the procedural Three.js stand-ins they replace):
- 1 Blender unit = 1 scene unit. Blender +Z is up, Blender -Y is the model's
  front (exports to Three.js +Z), origin at the ground contact point.
- Every model is illustrative industrial form, not engineered equipment.
"""
import math
import os
import sys

import bpy
from mathutils import Vector

OUT_DIR = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "public/models/blender"
ONLY = set(sys.argv[sys.argv.index("--") + 2:]) if "--" in sys.argv else set()
TAU = math.pi * 2


# ---------------------------------------------------------------- utilities

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


_MATERIALS = {}


def mat(name, color, metal=0.0, rough=0.6, emit=None, alpha=1.0):
    key = (name, color, metal, rough, emit, alpha)
    if key in _MATERIALS and _MATERIALS[key].name in bpy.data.materials:
        return _MATERIALS[key]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Roughness"].default_value = rough
    if emit:
        socket = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
        socket.default_value = (*emit, 1.0)
        if "Emission Strength" in bsdf.inputs:
            bsdf.inputs["Emission Strength"].default_value = 3.0
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        if hasattr(m, "surface_render_method"):
            m.surface_render_method = "BLENDED"
        else:
            m.blend_method = "BLEND"
    _MATERIALS[key] = m
    return m


def srgb(hex_value):
    """Hex sRGB -> linear tuple for Principled BSDF."""
    def lin(c):
        c /= 255.0
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (lin((hex_value >> 16) & 255), lin((hex_value >> 8) & 255), lin(hex_value & 255))


def _finish(obj, name, material, bevel=0.0, smooth=False):
    obj.name = name
    obj.data.materials.append(material)
    if bevel > 0:
        mod = obj.modifiers.new("bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        mod.limit_method = "ANGLE"
    if smooth:
        for poly in obj.data.polygons:
            poly.use_smooth = True
    return obj


def box(name, size, loc, material, rot=(0, 0, 0), bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.scale = size
    return _finish(obj, name, material, bevel)


def cyl(name, radius, depth, loc, material, rot=(0, 0, 0), verts=24, bevel=0.0, radius2=None, smooth=True):
    if radius2 is None:
        bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    else:
        bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=radius, radius2=radius2, depth=depth, location=loc, rotation=rot)
    return _finish(bpy.context.active_object, name, material, bevel, smooth)


def torus(name, major, minor, loc, material, rot=(0, 0, 0), major_seg=48, minor_seg=8):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=major_seg,
                                     minor_segments=minor_seg, location=loc, rotation=rot)
    return _finish(bpy.context.active_object, name, material, smooth=True)


def beam(name, a, b, thickness, material):
    """Square member between two points."""
    a, b = Vector(a), Vector(b)
    delta = b - a
    bpy.ops.mesh.primitive_cube_add(size=1, location=(a + b) / 2)
    obj = bpy.context.active_object
    obj.scale = (thickness, thickness, delta.length)
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(delta.normalized())
    return _finish(obj, name, material)


def pipe(name, a, b, radius, material, verts=10):
    a, b = Vector(a), Vector(b)
    delta = b - a
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=delta.length, location=(a + b) / 2)
    obj = bpy.context.active_object
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(delta.normalized())
    return _finish(obj, name, material, smooth=True)


def poly_prism(name, profile_xz, width, y_center, material, bevel=0.0):
    """Extrude a side profile (x, z) along Y — used for dump bodies and buckets."""
    mesh = bpy.data.meshes.new(name)
    half = width / 2
    verts = [(x, y_center - half, z) for x, z in profile_xz] + [(x, y_center + half, z) for x, z in profile_xz]
    n = len(profile_xz)
    faces = [list(range(n))[::-1], list(range(n, 2 * n))]
    faces += [[i, (i + 1) % n, n + (i + 1) % n, n + i] for i in range(n)]
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return _finish(obj, name, material, bevel)


def ring_of(count, radius, fn):
    for i in range(count):
        a = i * TAU / count
        fn(i, a, math.cos(a) * radius, math.sin(a) * radius)


def export(name):
    bpy.ops.object.select_all(action="SELECT")
    objs = bpy.context.selected_objects
    meshes = [o for o in objs if o.type == "MESH"]
    bpy.context.view_layer.objects.active = meshes[0]
    for o in meshes:
        bpy.context.view_layer.objects.active = o
        for mod in list(o.modifiers):
            bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.ops.object.select_all(action="SELECT")
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    bpy.ops.object.join()
    root = bpy.context.active_object
    root.name = name
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
    path = os.path.join(OUT_DIR, f"{name}.glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_apply=True,
                              export_yup=True, export_normals=True, export_materials="EXPORT")
    tris = sum(len(p.vertices) - 2 for p in root.data.polygons)
    print(f"[blender-models] {name}: {tris} tris -> {path}")


# ------------------------------------------------------------------ palette

def palette():
    return {
        "paint": mat("Safety yellow paint", srgb(0xd9a02b), 0.15, 0.45),
        "paint_dark": mat("Weathered yellow", srgb(0xb07d22), 0.1, 0.62),
        "steel": mat("Machined steel", srgb(0x8d979b), 0.75, 0.35),
        "frame": mat("Chassis black", srgb(0x2a2f31), 0.35, 0.6),
        "rubber": mat("Tyre rubber", srgb(0x18191a), 0.0, 0.92),
        "glass": mat("Cab glass", srgb(0x2d4650), 0.2, 0.08),
        "lamp": mat("Work lamp", srgb(0xfff1c8), 0.0, 0.3, emit=srgb(0xffe6a8)),
        "red": mat("Marker red", srgb(0xc0302a), 0.0, 0.4, emit=srgb(0x801010)),
        "plant_blue": mat("Process blue", srgb(0x386d84), 0.3, 0.5),
        "plant_grey": mat("Plant grey", srgb(0x808b86), 0.3, 0.6),
        "copper": mat("Drive copper", srgb(0x9e7856), 0.45, 0.5),
        "concrete": mat("Concrete", srgb(0x9a998f), 0.0, 0.92),
        "rail": mat("Safety rail", srgb(0xd8ad48), 0.2, 0.55),
        "water": mat("Process water", srgb(0x4f7a78), 0.1, 0.12),
        "slurry": mat("Graphite slurry", srgb(0x2b3134), 0.05, 0.3),
        "plate": mat("Filter plate", srgb(0xd8d4c4), 0.05, 0.55),
    }


# ------------------------------------------------------------------- fleet

def haul_truck():
    """Rigid-frame haul truck. Matches buildHaulTruck(): 5.6 wide, ~10.2 long, tyres r1.2."""
    p = palette()
    box("Chassis rails", (1.0, 9.4, 0.9), (-1.2, 0, 1.75), p["frame"], bevel=0.06)
    box("Chassis rails", (1.0, 9.4, 0.9), (1.2, 0, 1.75), p["frame"], bevel=0.06)
    for y in (3.7, 1.35, -2.75):
        box("Axle housing", (5.0, 0.55, 0.55), (0, y, 1.25), p["frame"], bevel=0.05)
    for side in (-1, 1):
        for y, dual in ((-2.75, False), (1.35, True), (3.7, True)):
            offsets = (side * 2.0, side * 2.95) if dual else (side * 2.55,)
            for x in offsets:
                cyl("Tyre", 1.22, 0.82 if dual else 0.95, (x, y, 1.22), p["rubber"], rot=(0, math.pi / 2, 0), verts=28, bevel=0.22)
                cyl("Rim", 0.68, 0.86 if dual else 0.99, (x, y, 1.22), p["steel"], rot=(0, math.pi / 2, 0), verts=16)
                ring_of(18, 1.18, lambda i, a, cy, cz, x=x, y=y: box(
                    "Tread lug", (0.84, 0.32, 0.16), (x, y + cy, 1.22 + cz), p["rubber"], rot=(-a, 0, 0)))
    # Dump body: sloped floor, flared sides and a canopy over the cab.
    body = [(-4.9, 3.0), (2.0, 3.0), (2.0, 5.4), (-4.9, 4.6)]
    poly_prism("Dump body", [(-y, z) for y, z in body], 5.4, 0, p["paint"], bevel=0.05)
    bpy.context.active_object.rotation_euler = (0, 0, math.pi / 2)
    box("Dump canopy", (5.6, 3.3, 0.28), (0, -3.35, 5.55), p["paint"], bevel=0.05)
    for x in (-2.75, 2.75):
        box("Body rib", (0.22, 6.4, 0.28), (x, 1.35, 4.2), p["paint_dark"])
        for y in (-0.4, 1.5, 3.4):
            box("Body side rib", (0.25, 0.3, 1.6), (x, y, 4.0), p["paint_dark"])
    box("Hoist cylinder", (0.45, 0.45, 2.2), (-1.4, -1.0, 2.6), p["steel"], rot=(0.5, 0, 0))
    box("Hoist cylinder", (0.45, 0.45, 2.2), (1.4, -1.0, 2.6), p["steel"], rot=(0.5, 0, 0))
    # Front deck: engine hood, radiator, upper deck, left-side cab and ladder.
    box("Engine hood", (2.6, 2.6, 1.8), (0, -3.6, 2.9), p["paint"], bevel=0.12)
    box("Radiator grille", (2.3, 0.18, 1.5), (0, -4.95, 2.6), p["frame"])
    for i in range(7):
        box("Grille bar", (2.2, 0.1, 0.08), (0, -5.05, 2.0 + i * 0.2), p["steel"])
    box("Upper deck", (5.6, 2.4, 0.18), (0, -3.6, 3.85), p["frame"])
    box("Front bumper", (5.6, 0.6, 0.55), (0, -5.0, 1.15), p["frame"], bevel=0.05)
    box("Operator cab", (1.8, 2.0, 1.9), (-1.75, -3.55, 4.9), p["paint"], bevel=0.08)
    box("Cab windscreen", (1.6, 0.06, 1.1), (-1.75, -4.56, 5.2), p["glass"])
    box("Cab side glass", (0.06, 1.6, 1.0), (-2.66, -3.55, 5.2), p["glass"])
    box("Cab roof", (2.0, 2.2, 0.16), (-1.75, -3.55, 5.9), p["frame"])
    for x in (0.3, 2.5):
        box("Deck handrail post", (0.08, 0.08, 1.0), (x, -4.7, 4.4), p["rail"])
    box("Deck handrail", (2.3, 0.08, 0.08), (1.4, -4.7, 4.9), p["rail"])
    for i in range(6):
        box("Access ladder rung", (1.0, 0.08, 0.06), (0.6, -5.05, 1.4 + i * 0.42), p["steel"])
    pipe("Exhaust stack", (1.6, -2.7, 3.9), (1.6, -2.7, 5.4), 0.16, p["frame"])
    for x in (-1.6, 1.6):
        box("Headlamp", (0.45, 0.1, 0.32), (x, -5.06, 3.35), p["lamp"])
        box("Rear lamp", (0.35, 0.1, 0.3), (x * 1.3, 4.95, 2.4), p["red"])
    box("Mirror", (0.1, 0.5, 0.7), (-2.85, -4.7, 4.9), p["frame"])
    export("haul_truck")


def excavator():
    """Hydraulic face shovel. Matches the replay stand-in footprint (9 × 11) before its ×2.2 scale."""
    p = palette()
    for x in (-3.4, 3.4):
        box("Track frame", (2.0, 10.4, 1.4), (x, 0, 1.1), p["frame"], bevel=0.25)
        cyl("Idler", 0.95, 2.1, (x, -4.7, 1.1), p["steel"], rot=(0, math.pi / 2, 0))
        cyl("Sprocket", 0.95, 2.1, (x, 4.7, 1.1), p["steel"], rot=(0, math.pi / 2, 0))
        for i in range(22):
            box("Track pad", (2.3, 0.42, 0.16), (x, -4.6 + i * 0.44, 0.08), p["frame"])
            box("Track pad", (2.3, 0.42, 0.16), (x, -4.6 + i * 0.44, 2.12), p["frame"])
        for y in (-3, -1, 1, 3):
            cyl("Track roller", 0.4, 2.2, (x, y, 0.55), p["steel"], rot=(0, math.pi / 2, 0), verts=12)
    box("Car body", (5.0, 5.0, 1.0), (0, 0, 1.5), p["frame"])
    cyl("Slew ring", 2.6, 0.5, (0, 0, 2.2), p["steel"], verts=32)
    box("Upper house", (7.0, 7.2, 3.0), (0, 0.6, 3.9), p["paint"], bevel=0.15)
    box("Counterweight", (7.2, 1.8, 2.4), (0, 4.6, 3.6), p["paint_dark"], bevel=0.2)
    box("Engine louvres", (0.08, 4.0, 1.6), (3.52, 1.6, 4.0), p["frame"])
    box("Cab", (2.4, 2.4, 2.6), (-2.2, -3.3, 6.3), p["paint"], bevel=0.1)
    box("Cab glass", (2.2, 0.06, 1.6), (-2.2, -4.52, 6.6), p["glass"])
    box("Walkway", (7.6, 7.6, 0.12), (0, 0.4, 5.45), p["frame"])
    for i in range(9):
        box("Walkway rail post", (0.07, 0.07, 1.0), (3.75, -3.2 + i * 0.85, 5.95), p["rail"])
    box("Walkway rail", (0.07, 7.0, 0.07), (3.75, 0.2, 6.45), p["rail"])
    # Boom, stick and a bottom-dump face bucket reaching forward (-Y).
    beam("Boom", (0.0, -3.0, 4.5), (0.0, -8.5, 9.5), 1.5, p["paint"])
    beam("Stick", (0.0, -8.5, 9.5), (0.0, -11.2, 4.0), 1.2, p["paint"])
    for x in (-0.9, 0.9):
        pipe("Boom cylinder", (x, -2.2, 3.2), (x, -6.8, 8.4), 0.28, p["steel"])
        pipe("Stick cylinder", (x, -4.0, 6.0), (x, -9.6, 7.8), 0.24, p["steel"])
    bucket = [(0, 0), (2.8, 0), (3.4, 1.2), (3.0, 3.2), (0.4, 3.4)]
    poly_prism("Face bucket", [(-(y + 10.0), z + 1.0) for y, z in bucket], 3.6, 0, p["paint_dark"], bevel=0.08)
    bpy.context.active_object.rotation_euler = (0, 0, math.pi / 2)
    for i in range(5):
        box("Bucket tooth", (0.3, 0.7, 0.3), (-1.4 + i * 0.7, -13.6, 1.3), p["steel"])
    box("Boom lamp", (0.5, 0.12, 0.3), (0, -6.0, 8.0), p["lamp"])
    export("excavator")


def dozer():
    """Track dozer for pit-floor and dump clean-up; ~4.6 wide, 7.6 long."""
    p = palette()
    for x in (-1.8, 1.8):
        box("Track frame", (1.0, 5.6, 1.1), (x, 0.3, 0.75), p["frame"], bevel=0.2)
        for i in range(16):
            box("Track grouser", (1.1, 0.34, 0.12), (x, -2.4 + i * 0.36, 0.06), p["frame"])
    box("Engine hood", (2.4, 3.0, 1.4), (0, -0.6, 2.1), p["paint"], bevel=0.12)
    box("Rear body", (3.2, 2.4, 1.6), (0, 2.0, 2.0), p["paint"], bevel=0.1)
    box("ROPS cab", (2.2, 2.0, 1.9), (0, 1.6, 3.75), p["paint"], bevel=0.06)
    box("Cab glass", (2.0, 0.05, 1.2), (0, 0.58, 3.85), p["glass"])
    box("Cab roof", (2.6, 2.4, 0.15), (0, 1.6, 4.75), p["frame"])
    blade = [(0, 0), (0.6, 0), (0.9, 1.2), (0.6, 2.2), (0.1, 2.0)]
    poly_prism("Push blade", [(-(y + 3.7), z) for y, z in blade], 4.6, 0, p["paint_dark"], bevel=0.05)
    bpy.context.active_object.rotation_euler = (0, 0, math.pi / 2)
    for x in (-1.3, 1.3):
        pipe("Blade lift cylinder", (x, -1.6, 2.4), (x, -3.3, 1.7), 0.14, p["steel"])
        beam("Push arm", (x * 1.4, -0.5, 0.8), (x * 1.4, -3.4, 0.6), 0.3, p["frame"])
    beam("Ripper shank", (0, 3.4, 1.4), (0, 4.0, 0.0), 0.3, p["frame"])
    box("Ripper beam", (2.0, 0.4, 0.4), (0, 3.4, 1.4), p["frame"])
    pipe("Exhaust", (0.6, -1.4, 2.8), (0.6, -1.4, 3.8), 0.09, p["frame"])
    for x in (-0.8, 0.8):
        box("Lamp", (0.3, 0.1, 0.2), (x, 0.55, 4.55), p["lamp"])
    export("dozer")


# ------------------------------------------------------------------- plant

def ball_mill():
    """Grinding mill shell. Axis along Blender Z (Three.js local Y) so it nests in the rotating drum:
    radius 8, shell length 23, centred on the origin."""
    p = palette()
    cyl("Mill shell", 8.0, 19.0, (0, 0, 0), p["plant_blue"], verts=48)
    for sign in (-1, 1):
        cyl("Mill head", 8.0, 2.2, (0, 0, sign * 10.6), p["plant_blue"], verts=48, radius2=3.0,
            rot=(0 if sign > 0 else math.pi, 0, 0))
        cyl("Trunnion neck", 2.6, 2.0, (0, 0, sign * 12.6), p["steel"], verts=24)
        torus("Head flange", 8.05, 0.32, (0, 0, sign * 9.5), p["frame"])
        ring_of(32, 8.12, lambda i, a, x, y, s=sign: cyl(
            "Flange bolt", 0.14, 0.5, (x, y, s * 9.5), p["steel"], rot=(math.cos(a + math.pi / 2) * 0 + math.pi / 2, 0, a + math.pi / 2), verts=6))
    torus("Girth gear", 8.9, 0.55, (0, 0, 6.0), p["copper"], major_seg=64)
    ring_of(64, 9.4, lambda i, a, x, y: box("Gear tooth", (0.32, 0.5, 0.9), (x, y, 6.0), p["copper"], rot=(0, 0, a)))
    for z in (-6.0, -2.0, 2.0):
        torus("Shell bolt ring", 8.02, 0.16, (0, 0, z), p["frame"], major_seg=48, minor_seg=6)
    ring_of(12, 8.06, lambda i, a, x, y: box("Liner bolt strip", (0.3, 0.3, 18.6), (x, y, 0), p["frame"], rot=(0, 0, a)))
    box("Inspection door", (2.4, 0.3, 3.0), (0, -8.1, -3.5), p["steel"], bevel=0.05)
    export("ball_mill")


def cone_crusher():
    """Cone crusher on a steel support tower; origin at the pad, crusher crown ~26 high."""
    p = palette()
    for x in (-6, 6):
        for y in (-6, 6):
            box("Tower column", (0.8, 0.8, 13.0), (x, y, 6.5), p["plant_grey"])
    for z in (4.5, 9.0, 13.0):
        for (a, b) in (((-6, -6), (6, -6)), ((6, -6), (6, 6)), ((6, 6), (-6, 6)), ((-6, 6), (-6, -6))):
            beam("Tower brace", (a[0], a[1], z), (b[0], b[1], z), 0.5, p["plant_grey"])
    for (a, b) in (((-6, -6, 0.5), (6, -6, 4.5)), ((6, 6, 0.5), (-6, 6, 4.5)), ((-6, 6, 4.5), (-6, -6, 9.0))):
        beam("Tower diagonal", a, b, 0.35, p["plant_grey"])
    box("Operating floor", (14.5, 14.5, 0.4), (0, 0, 13.3), p["frame"])
    for i in range(12):
        x = -7 + i * 14 / 11
        box("Floor rail post", (0.12, 0.12, 1.1), (x, -7.1, 14.0), p["rail"])
    box("Floor rail", (14.0, 0.1, 0.1), (0, -7.1, 14.55), p["rail"])
    cyl("Main frame", 5.2, 4.5, (0, 0, 15.75), p["plant_grey"], verts=40)
    torus("Frame flange", 5.3, 0.35, (0, 0, 18.0), p["frame"])
    cyl("Concave bowl", 5.6, 3.5, (0, 0, 19.75), p["plant_blue"], verts=40, radius2=4.6)
    cyl("Adjustment ring", 6.0, 1.0, (0, 0, 18.4), p["copper"], verts=40)
    ring_of(10, 5.8, lambda i, a, x, y: cyl("Clamp cylinder", 0.35, 2.0, (x, y, 19.3), p["steel"], verts=10))
    cyl("Feed hopper", 4.8, 3.0, (0, 0, 23.0), p["plant_grey"], verts=32, radius2=6.4)
    for a in (0, math.pi / 2):
        box("Spider arm", (12.0, 0.8, 0.8), (0, 0, 21.6), p["frame"], rot=(0, 0, a))
    cyl("Spider cap", 1.1, 1.4, (0, 0, 22.2), p["copper"], verts=16)
    box("Drive motor", (2.6, 4.0, 2.4), (0, 8.5, 15.0), p["plant_blue"], bevel=0.1)
    box("Motor plinth", (4.0, 5.0, 2.4), (0, 8.5, 12.6), p["concrete"])
    box("V-belt guard", (1.2, 6.4, 2.6), (2.0, 5.6, 15.6), p["rail"], bevel=0.15)
    export("cone_crusher")


def thickener():
    """Open thickener tank with bridge, centre drive and rake. Radius 17, rim at 11.5."""
    p = palette()
    cyl("Tank wall", 17.0, 11.5, (0, 0, 5.75), p["concrete"], verts=64)
    cyl("Liquor surface", 16.6, 0.2, (0, 0, 10.75), p["water"], verts=64)
    torus("Overflow launder", 16.4, 0.55, (0, 0, 11.2), p["plant_grey"], major_seg=64)
    ring_of(24, 17.3, lambda i, a, x, y: box("Rim handrail post", (0.14, 0.14, 1.2), (x, y, 12.1), p["rail"]))
    torus("Rim handrail", 17.3, 0.07, (0, 0, 12.7), p["rail"], major_seg=64, minor_seg=6)
    # Bridge truss from the rim to the centre.
    for side in (-1.0, 1.0):
        beam("Bridge chord", (-17.5, side, 12.0), (0, side, 12.0), 0.35, p["plant_grey"])
        beam("Bridge top chord", (-17.5, side, 13.6), (0, side, 13.6), 0.3, p["plant_grey"])
        for i in range(9):
            x = -17.5 + i * 17.5 / 8
            beam("Bridge web", (x, side, 12.0), (x + 17.5 / 16, side, 13.6), 0.18, p["plant_grey"])
            box("Bridge rail post", (0.1, 0.1, 1.0), (x, side * 1.3, 12.7), p["rail"])
    box("Bridge deck", (17.5, 2.2, 0.16), (-8.75, 0, 12.15), p["frame"])
    cyl("Centre column", 1.2, 12.0, (0, 0, 6.0), p["steel"], verts=20)
    cyl("Feedwell", 3.2, 3.5, (0, 0, 9.8), p["plant_grey"], verts=32)
    cyl("Drive head", 2.0, 2.4, (0, 0, 13.6), p["plant_blue"], verts=24)
    box("Drive motor", (1.4, 2.0, 1.2), (1.6, 0, 14.4), p["copper"], bevel=0.08)
    for a in (0, math.pi):
        beam("Rake arm", (math.cos(a) * 1.0, math.sin(a) * 1.0, 10.5), (math.cos(a) * 15.5, math.sin(a) * 15.5, 10.4), 0.45, p["steel"])
    pipe("Feed pipe", (-17.5, -0.6, 12.6), (-3.0, -0.6, 11.0), 0.35, p["copper"])
    pipe("Underflow line", (0, 0, 0.6), (19.0, 0, 0.6), 0.5, p["copper"])
    box("Underflow pump", (2.2, 1.6, 1.6), (19.8, 0, 0.8), p["plant_blue"], bevel=0.1)
    export("thickener")


def filter_press():
    """Plate-and-frame filter press, ~37 long (X), centred, origin on the pad."""
    p = palette()
    for y in (-3.2, 3.2):
        box("Side beam", (34.0, 0.7, 0.9), (0, y, 7.2), p["plant_blue"], bevel=0.06)
    box("Fixed head", (1.6, 8.0, 8.0), (-17.4, 0, 5.0), p["plant_blue"], bevel=0.1)
    box("Cylinder head", (1.8, 8.0, 8.0), (17.4, 0, 5.0), p["plant_blue"], bevel=0.1)
    cyl("Hydraulic ram", 0.9, 5.0, (14.0, 0, 5.2), p["steel"], rot=(0, math.pi / 2, 0), verts=16)
    box("Moving head", (1.0, 7.0, 7.0), (11.2, 0, 4.9), p["plant_blue"])
    for i in range(36):
        box("Filter plate", (0.55, 6.6, 6.6), (-16.2 + i * 0.75, 0, 4.9), p["plate"], bevel=0.04)
    for x in (-17.4, 17.4):
        for y in (-3.4, 3.4):
            box("Press leg", (1.0, 1.0, 1.6), (x, y, 0.8), p["frame"])
    box("Drip tray", (34.0, 9.0, 0.3), (0, 0, 0.6), p["steel"])
    box("Cake chute", (30.0, 8.0, 0.2), (0, 0, 1.2), p["slurry"], rot=(0.05, 0, 0))
    box("Hydraulic power pack", (3.0, 4.0, 3.2), (21.0, 0, 1.6), p["plant_grey"], bevel=0.1)
    box("Operator platform", (34.0, 2.0, 0.2), (0, -5.0, 3.0), p["frame"])
    for i in range(12):
        box("Platform rail post", (0.1, 0.1, 1.1), (-16.5 + i * 3.0, -5.9, 3.6), p["rail"])
    box("Platform rail", (34.0, 0.08, 0.08), (0, -5.9, 4.15), p["rail"])
    pipe("Feed manifold", (-17.4, 2.0, 9.0), (-23.0, 2.0, 9.0), 0.4, p["copper"])
    export("filter_press")


def rom_feed_station():
    """Truck dump pocket over an apron feeder and sizer. Origin at pad level, hopper centred;
    the conveyor take-off sits at (0, 18) in Three.js height, matching the procedural start point."""
    p = palette()
    box("Tipping wall", (22.0, 3.0, 9.0), (0, 13.5, 4.5), p["concrete"], bevel=0.1)
    box("Tipping apron", (22.0, 12.0, 0.6), (0, 17.0, 8.7), p["concrete"])
    box("Ramp", (16.0, 10.6, 0.4), (0, 18.0, 4.5), p["concrete"], rot=(-0.83, 0, 0))
    for x in (-8.3, 8.3):
        box("Ramp edge bund", (0.8, 10.6, 1.0), (x, 18.0, 5.2), p["concrete"], rot=(-0.83, 0, 0))
    box("Wheel stop", (14.0, 0.8, 1.2), (0, 9.4, 9.6), p["rail"], bevel=0.08)
    for x in (-7.5, 7.5):
        for y in (-7.5, 7.5):
            box("Hopper column", (1.0, 1.0, 16.0), (x, y, 8.0), p["plant_grey"])
    for z in (5.0, 10.5):
        for a, b in (((-7.5, -7.5), (7.5, -7.5)), ((-7.5, 7.5), (7.5, 7.5)), ((-7.5, -7.5), (-7.5, 7.5)), ((7.5, -7.5), (7.5, 7.5))):
            beam("Hopper bracing", (a[0], a[1], z), (b[0], b[1], z), 0.45, p["plant_grey"])
    cyl("Dump hopper", 11.5, 7.0, (0, 0, 17.5), p["paint_dark"], verts=4, radius2=4.2, rot=(math.pi, 0, math.pi / 4), smooth=False)
    for i in range(9):
        box("Grizzly bar", (0.35, 15.0, 0.4), (-6.4 + i * 1.6, 0, 21.2), p["frame"])
    box("Grizzly frame", (16.0, 16.0, 0.5), (0, 0, 20.9), p["frame"])
    box("Apron feeder", (4.5, 14.0, 2.2), (0, -3.0, 12.4), p["frame"], bevel=0.1)
    for i in range(14):
        box("Apron pan", (4.3, 0.9, 0.25), (0, -9.6 + i * 1.0, 13.6), p["steel"])
    box("Feeder drive", (2.4, 2.4, 2.0), (3.6, -9.0, 12.4), p["plant_blue"], bevel=0.1)
    box("Sizer house", (8.0, 7.0, 6.0), (0, -12.0, 15.0), p["plant_grey"], bevel=0.15)
    box("Sizer roof", (8.6, 7.6, 0.3), (0, -12.0, 18.15), p["plant_blue"])
    box("Sizer motor", (2.0, 3.0, 1.8), (4.8, -12.0, 16.0), p["plant_blue"], bevel=0.1)
    box("Control room", (5.0, 4.0, 3.2), (-9.5, -4.0, 14.0), p["paint"], bevel=0.1)
    box("Control room glass", (4.6, 0.06, 1.2), (-9.5, -6.02, 14.4), p["glass"])
    for i in range(14):
        box("Stair tread", (1.6, 0.35, 0.12), (-10.8, 4.0 - i * 0.55, 1.0 + i * 0.85), p["frame"])
    beam("Stair stringer", (-11.6, 4.0, 0.6), (-11.6, -3.2, 12.2), 0.18, p["rail"])
    beam("Stair stringer", (-10.0, 4.0, 0.6), (-10.0, -3.2, 12.2), 0.18, p["rail"])
    box("Dust curtain", (5.0, 0.1, 3.0), (0, -15.6, 14.6), p["rubber"])
    for x in (-5.0, 5.0):
        box("Floodlight", (0.6, 0.3, 0.4), (x, 7.6, 16.4), p["lamp"])
    export("rom_feed_station")


def conveyor_module():
    """1-unit-long overland conveyor bay (Three.js local Z), stretched per segment at runtime.
    Belt centreline at height 0; up is Three.js +Y."""
    p = palette()
    half = 0.5
    for x in (-2.3, 2.3):
        box("Truss bottom chord", (0.3, 1.0, 0.3), (x, 0, -1.4), p["plant_grey"])
        box("Truss top chord", (0.3, 1.0, 0.3), (x, 0, 0.1), p["plant_grey"])
        beam("Truss diagonal", (x, -half, -1.4), (x, half, 0.1), 0.16, p["plant_grey"])
        box("Truss post", (0.2, 0.2, 1.5), (x, -half + 0.1, -0.65), p["plant_grey"])
    for y in (-0.36, -0.12, 0.12, 0.36):
        cyl("Centre idler", 0.16, 1.6, (0, y, 0.25), p["steel"], rot=(0, math.pi / 2, 0), verts=8)
        for side in (-1, 1):
            cyl("Wing idler", 0.16, 1.4, (side * 1.45, y, 0.55), p["steel"], rot=(0, math.pi / 2 + side * 0.6, 0), verts=8)
        cyl("Return idler", 0.12, 3.8, (0, y, -1.15), p["steel"], rot=(0, math.pi / 2, 0), verts=8)
    box("Belt carry", (1.7, 1.0, 0.08), (0, 0, 0.43), p["rubber"])
    for side in (-1, 1):
        box("Belt wing", (1.45, 1.0, 0.08), (side * 1.5, 0, 0.72), p["rubber"], rot=(0, -side * 0.6, 0))
    box("Belt ore", (1.6, 1.0, 0.3), (0, 0, 0.62), p["slurry"])
    box("Belt return", (3.6, 1.0, 0.06), (0, 0, -1.05), p["rubber"])
    box("Walkway grating", (1.2, 1.0, 0.08), (3.1, 0, -0.1), p["frame"])
    box("Handrail", (0.07, 1.0, 0.07), (3.65, 0, 1.0), p["rail"])
    box("Knee rail", (0.06, 1.0, 0.06), (3.65, 0, 0.45), p["rail"])
    box("Handrail post", (0.07, 0.07, 1.1), (3.65, 0, 0.45), p["rail"])
    box("Cross member", (5.6, 0.25, 0.25), (0.6, 0, -1.4), p["plant_grey"])
    export("conveyor_module")


def admin_lab_building():
    """Two-storey administration block with a laboratory wing. Footprint 75 × 44, front faces -Y (Three.js +Z)."""
    p = palette()
    clad = mat("Office cladding", srgb(0xc9cbc4), 0.05, 0.75)
    trim = mat("Office trim", srgb(0x3b4a50), 0.3, 0.5)
    roof = mat("Roof sheet", srgb(0x5d6a6a), 0.35, 0.55)
    box("Office slab", (77.0, 46.0, 0.8), (0, 0, 0.4), p["concrete"])
    box("Office block", (46.0, 26.0, 13.0), (-14.5, -9.0, 7.3), clad, bevel=0.15)
    box("Lab wing", (27.0, 40.0, 9.5), (24.0, 2.0, 5.55), clad, bevel=0.15)
    box("Link corridor", (6.0, 12.0, 6.0), (7.0, 6.0, 3.8), clad)
    for floor in (0, 1):
        z = 4.6 + floor * 5.6
        box("Window band", (44.0, 0.2, 2.4), (-14.5, -22.1, z), p["glass"])
        for i in range(12):
            box("Mullion", (0.25, 0.3, 2.5), (-36.0 + i * 3.9, -22.2, z), trim)
        box("Sunshade fin", (45.0, 1.4, 0.2), (-14.5, -22.6, z + 1.5), trim)
        box("Side window band", (0.2, 22.0, 2.4), (-37.6, -9.0, z), p["glass"])
    for i in range(6):
        box("Lab window", (3.0, 0.2, 2.0), (13.5 + i * 4.2, -18.1, 5.2), p["glass"])
    box("Entrance canopy", (12.0, 6.0, 0.5), (-14.5, -24.5, 6.0), trim)
    for x in (-19.5, -9.5):
        box("Canopy post", (0.35, 0.35, 5.8), (x, -27.0, 2.9), trim)
    box("Entrance glazing", (8.0, 0.25, 4.0), (-14.5, -22.2, 2.8), p["glass"])
    box("Office roof", (47.0, 27.0, 0.6), (-14.5, -9.0, 14.1), roof)
    box("Parapet", (47.0, 0.5, 1.2), (-14.5, -22.4, 14.6), trim)
    box("Lab roof", (28.0, 41.0, 0.6), (24.0, 2.0, 10.6), roof)
    for i in range(3):
        box("HVAC unit", (4.0, 3.0, 2.0), (-28.0 + i * 8.0, -4.0, 15.4), p["plant_grey"], bevel=0.1)
    for i in range(4):
        cyl("Fume stack", 0.5, 5.0, (17.0 + i * 4.5, 14.0, 13.4), p["steel"], verts=12)
    for row in range(3):
        for col in range(6):
            box("Solar panel", (5.0, 2.6, 0.15), (-34.0 + col * 6.2, 2.0 - row * 3.4, 15.1), p["glass"], rot=(0.25, 0, 0))
    box("Water tank stand", (6.0, 6.0, 0.4), (34.0, 18.0, 6.0), p["frame"])
    cyl("Water tank", 2.8, 4.0, (34.0, 18.0, 8.2), p["plant_grey"], verts=20)
    for x in (31.5, 36.5):
        for y in (15.5, 20.5):
            box("Tank leg", (0.3, 0.3, 6.0), (x, y, 3.0), p["frame"])
    for i in range(10):
        box("Parking bay line", (0.25, 5.0, 0.05), (-36.0 + i * 3.2, -33.0, 0.85), p["plate"])
    export("admin_lab_building")


def heavy_vehicle_workshop():
    """High-bay HV workshop with roller-door bays and lean-to stores. Footprint 115 × 58, doors face -Y."""
    p = palette()
    clad = mat("Workshop cladding", srgb(0xa9b0aa), 0.15, 0.7)
    roof = mat("Workshop roof", srgb(0x55615f), 0.35, 0.5)
    door = mat("Roller door", srgb(0x8b8f86), 0.4, 0.45)
    box("Workshop slab", (118.0, 66.0, 0.8), (0, -3.0, 0.4), p["concrete"])
    box("High bay", (82.0, 58.0, 22.0), (-16.5, 0, 11.8), clad, bevel=0.2)
    box("Stores lean-to", (33.0, 58.0, 11.0), (41.0, 0, 6.3), clad, bevel=0.15)
    rise = 5.0
    for side in (-1, 1):
        box("Pitched roof", (83.0, 30.5, 0.5), (-16.5, side * 14.6, 22.8 + rise / 2), roof, rot=(side * -math.atan2(rise, 29.0), 0, 0))
    box("Ridge vent", (80.0, 2.0, 1.2), (-16.5, 0, 22.8 + rise + 0.6), p["plant_grey"])
    for i in range(8):
        box("Skylight strip", (6.0, 22.0, 0.08), (-52.0 + i * 10.2, -14.0, 22.8 + rise / 2 + 0.35), p["glass"], rot=(math.atan2(rise, 29.0), 0, 0))
    box("Lean-to roof", (34.0, 59.0, 0.5), (41.0, 0, 12.1), roof, rot=(0, -0.08, 0))
    for i, x in enumerate((-46.0, -16.5, 13.0)):
        box("Door portal", (22.0, 0.6, 20.0), (x, -29.2, 10.8), p["frame"])
        box("Roller door", (20.0, 0.4, 18.0), (x, -29.5, 9.8), door)
        for j in range(16):
            box("Door slat", (20.0, 0.12, 0.15), (x, -29.75, 1.5 + j * 1.1), p["frame"])
        box("Bay apron line", (0.4, 14.0, 0.05), (x - 10.5, -37.0, 0.85), p["rail"])
        box("Bay apron line", (0.4, 14.0, 0.05), (x + 10.5, -37.0, 0.85), p["rail"])
    for i in range(10):
        box("Wall column", (0.6, 0.6, 22.0), (-57.0 + i * 9.0, 29.3, 11.8), p["plant_grey"])
    for i in range(4):
        box("Stores window", (4.0, 0.2, 1.6), (30.0 + i * 7.5, -29.2, 7.5), p["glass"])
    box("Stores door", (3.0, 0.3, 4.0), (48.0, -29.3, 2.8), door)
    box("Wash bay slab", (24.0, 16.0, 0.6), (-46.0, -44.0, 0.5), p["concrete"])
    for x in (-57.0, -35.0):
        box("Wash bay wall", (0.5, 16.0, 3.0), (x, -44.0, 2.0), p["concrete"])
    pipe("Wash gantry", (-57.0, -44.0, 7.0), (-35.0, -44.0, 7.0), 0.3, p["steel"])
    cyl("Diesel tank", 3.0, 14.0, (52.0, -44.0, 3.5), p["paint"], rot=(0, math.pi / 2, 0), verts=20)
    box("Bund wall", (18.0, 9.0, 1.5), (52.0, -44.0, 1.2), p["concrete"])
    for i in range(3):
        box("Wall vent", (6.0, 0.2, 2.0), (-46.0 + i * 29.5, 29.4, 18.0), p["frame"])
    export("heavy_vehicle_workshop")


def flotation_cell():
    """Rectangular forced-air flotation cell, footprint 12 × 18 (Three.js X × Z), lip at 12.
    Matches the secondary-train box stand-in; froth launder runs along the -Y (front) side."""
    p = palette()
    froth = mat("Graphite froth", srgb(0x3a3f41), 0.15, 0.85)
    for x in (-4.6, 4.6):
        for y in (-7.4, 7.4):
            box("Cell support leg", (0.9, 0.9, 2.2), (x, y, 1.1), p["frame"])
    box("Cell base frame", (11.6, 17.6, 0.6), (0, 0, 2.4), p["frame"])
    box("Cell tank", (11.0, 17.0, 9.4), (0, 0, 7.4), p["plant_blue"], bevel=0.12)
    for y in (-5.7, 0.0, 5.7):
        box("Tank stiffener", (11.3, 0.35, 9.4), (0, y, 7.4), p["plant_grey"])
    box("Froth surface", (10.4, 16.4, 0.2), (0, 0, 11.9), froth)
    box("Lip rim", (11.4, 17.4, 0.3), (0, 0, 12.15), p["plant_grey"])
    box("Froth launder", (11.4, 1.6, 1.4), (0, -9.3, 11.3), p["steel"], bevel=0.05)
    pipe("Launder downcomer", (5.0, -9.3, 10.6), (5.0, -9.3, 1.0), 0.45, p["copper"])
    # Mechanism bridge with motor, drive and air header.
    box("Mechanism bridge", (12.0, 2.2, 0.6), (0, 0, 13.0), p["frame"])
    cyl("Drive motor", 1.1, 2.6, (0, 0, 14.6), p["plant_blue"], verts=20)
    box("Vee-belt guard", (3.2, 1.2, 1.4), (-1.6, 0, 14.0), p["paint"], bevel=0.08)
    cyl("Shaft standpipe", 0.5, 2.0, (0, 0, 12.4), p["steel"], verts=12)
    pipe("Air header", (-6.2, 1.4, 13.6), (6.2, 1.4, 13.6), 0.32, p["copper"])
    pipe("Air drop", (0, 1.4, 13.6), (0, 0.6, 12.6), 0.2, p["copper"])
    # Operator walkway along the +Y side with handrail.
    box("Walkway grating", (11.6, 1.8, 0.15), (0, 9.6, 12.2), p["frame"])
    for i in range(6):
        box("Walkway rail post", (0.1, 0.1, 1.1), (-5.5 + i * 2.2, 10.4, 12.8), p["rail"])
    box("Walkway rail", (11.6, 0.08, 0.08), (0, 10.4, 13.35), p["rail"])
    box("Level probe housing", (0.8, 0.8, 1.2), (4.2, 6.5, 12.9), p["plant_grey"])
    box("Tailings box", (2.6, 2.6, 3.2), (0, 9.8, 4.2), p["plant_grey"], bevel=0.08)
    export("flotation_cell")


def process_tank():
    """Agitated process-water tank on a plinth: radius 7, shell 1.5 → 16.5, ladder on the -Y front."""
    p = palette()
    cyl("Tank plinth", 7.8, 1.5, (0, 0, 0.75), p["concrete"], verts=48)
    cyl("Tank shell", 7.0, 15.0, (0, 0, 9.0), p["plant_grey"], verts=48)
    for z in (5.0, 9.0, 13.0):
        torus("Shell ring", 7.05, 0.12, (0, 0, z), p["steel"], major_seg=48, minor_seg=6)
    cyl("Tank roof", 7.2, 0.4, (0, 0, 16.7), p["steel"], verts=48)
    cyl("Roof cone", 7.0, 1.0, (0, 0, 17.4), p["steel"], verts=48, radius2=1.4)
    ring_of(20, 7.0, lambda i, a, x, y: box("Roof rail post", (0.1, 0.1, 1.1), (x, y, 17.4), p["rail"]))
    torus("Roof handrail", 7.0, 0.06, (0, 0, 17.95), p["rail"], major_seg=48, minor_seg=6)
    box("Agitator bridge", (14.4, 1.4, 0.5), (0, 0, 18.1), p["frame"])
    cyl("Agitator gearbox", 1.0, 1.6, (0, 0, 19.1), p["plant_blue"], verts=20)
    box("Agitator motor", (1.2, 1.2, 1.8), (0, 0, 20.6), p["plant_blue"], bevel=0.08)
    for i in range(13):
        box("Ladder rung", (1.8, 0.12, 0.12), (0, -7.5, 2.2 + i * 1.2), p["rail"])
    for x in (-0.9, 0.9):
        box("Ladder stile", (0.14, 0.14, 15.6), (x, -7.5, 9.6), p["rail"])
    for i in range(5):
        torus("Ladder cage hoop", 0.95, 0.05, (0, -8.3, 6.0 + i * 2.4), p["rail"], major_seg=16, minor_seg=4)
    pipe("Inlet nozzle", (5.0, -5.0, 14.0), (8.6, -8.6, 14.0), 0.35, p["copper"])
    pipe("Outlet nozzle", (-5.0, -5.0, 2.6), (-8.4, -8.4, 2.6), 0.45, p["copper"])
    box("Outlet valve", (1.0, 1.0, 1.0), (-8.6, -8.6, 2.6), p["red"])
    export("process_tank")


def transformer():
    """Oil-filled power transformer on a plinth: 5 × 7 footprint (Three.js X × Z), tank top at 6.2."""
    p = palette()
    tank_paint = mat("Transformer grey", srgb(0x7d8a86), 0.35, 0.5)
    insulator = mat("Porcelain brown", srgb(0x6b3a24), 0.1, 0.3)
    box("Transformer plinth", (6.0, 8.0, 0.6), (0, 0, 0.3), p["concrete"])
    box("Transformer tank", (4.0, 5.0, 4.6), (0, 0, 3.0), tank_paint, bevel=0.08)
    box("Tank cover", (4.3, 5.3, 0.25), (0, 0, 5.4), tank_paint)
    for side in (-1, 1):
        for i in range(9):
            box("Radiator fin", (0.9, 0.08, 3.6), (side * 2.6, -2.0 + i * 0.5, 2.9), tank_paint)
        pipe("Radiator header", (side * 2.6, -2.2, 4.8), (side * 2.6, 2.2, 4.8), 0.12, tank_paint)
    cyl("Conservator", 0.55, 3.6, (0, 2.2, 6.6), tank_paint, rot=(0, math.pi / 2, 0), verts=16)
    for x in (-1.2, 1.2):
        box("Conservator saddle", (0.2, 0.3, 1.0), (x, 2.2, 5.9), tank_paint)
    for i in range(3):
        x = -1.2 + i * 1.2
        cyl("HV bushing", 0.18, 2.0, (x, -1.0, 6.5), insulator, verts=10)
        for k in range(4):
            cyl("Bushing shed", 0.32, 0.08, (x, -1.0, 5.9 + k * 0.4), insulator, verts=12)
        cyl("LV bushing", 0.12, 0.9, (x, 1.0, 5.95), insulator, verts=8)
    box("Marshalling box", (1.0, 0.5, 1.2), (1.2, -2.8, 2.2), p["plant_grey"])
    box("Danger plate", (0.6, 0.04, 0.4), (-1.0, -2.53, 3.6), p["paint"])
    export("transformer")


def shipping_container():
    """40 ft container stand-in, 8 × 18 footprint (Three.js X × Z) on corner blocks, 5 tall."""
    p = palette()
    paint = mat("Container blue", srgb(0x34566b), 0.3, 0.55)
    box("Container body", (7.6, 17.6, 4.6), (0, 0, 2.7), paint)
    for i in range(30):
        y = -8.4 + i * 0.58
        for side in (-1, 1):
            box("Corrugation", (0.12, 0.26, 4.3), (side * 3.85, y, 2.7), paint)
    for i in range(8):
        box("Roof bow", (7.6, 0.2, 0.1), (0, -7.7 + i * 2.2, 5.05), paint)
    for x in (-3.75, 3.75):
        for y in (-8.75, 8.75):
            box("Corner casting", (0.4, 0.4, 5.0), (x, y, 2.5), p["frame"])
    for side in (-1, 1):
        box("Bottom rail", (0.3, 17.6, 0.4), (side * 3.75, 0, 0.4), p["frame"])
        box("Top rail", (0.3, 17.6, 0.3), (side * 3.75, 0, 4.9), p["frame"])
    box("Door frame", (7.8, 0.2, 4.8), (0, -8.85, 2.6), p["frame"])
    for x in (-1.9, 1.9):
        box("Door leaf", (3.6, 0.1, 4.4), (x, -8.98, 2.6), paint)
        for dx in (-1.0, 1.0):
            box("Locking bar", (0.08, 0.12, 4.3), (x + dx, -9.06, 2.6), p["steel"])
    export("shipping_container")


def bulk_bag_stack():
    """Concentrate bulk bags (FIBC) on pallets, 2 × 2 × 2, ~7 × 7 footprint, ~6 tall."""
    p = palette()
    bag = mat("Woven polypropylene", srgb(0xd9d3c3), 0.0, 0.9)
    strap = mat("Lifting loop", srgb(0x2d5a8c), 0.0, 0.7)
    pallet = mat("Pallet timber", srgb(0x8a6a44), 0.0, 0.85)
    for x in (-1.75, 1.75):
        for y in (-1.75, 1.75):
            for tier in (0, 1):
                z0 = tier * 3.0
                box("Pallet", (3.2, 3.2, 0.3), (x, y, z0 + 0.15), pallet)
                box("Bulk bag", (3.1, 3.1, 2.4), (x, y, z0 + 1.5), bag, bevel=0.35)
                for dx, dy in ((-1, -1), (-1, 1), (1, -1), (1, 1)):
                    torus("Lifting loop", 0.22, 0.05, (x + dx * 1.15, y + dy * 1.15, z0 + 2.75), strap,
                          rot=(math.pi / 2, 0, math.pi / 4 * dx * dy), major_seg=10, minor_seg=4)
                box("Bag label", (1.2, 0.03, 0.8), (x, y - 1.56, z0 + 1.5), p["plate"])
    export("bulk_bag_stack")



# ------------------------------------------------------------ site support

def light_tower():
    """Trailer-mounted light tower: 2.4 × 5.6 footprint, mast raised to ~9.5."""
    p = palette()
    box("Tower trailer deck", (2.2, 4.6, 0.3), (0, 0.4, 0.95), p["frame"])
    box("Generator housing", (1.9, 2.4, 1.5), (0, 1.3, 1.85), p["paint"], bevel=0.06)
    for i in range(5):
        box("Louvre", (0.04, 1.8, 0.08), (0.96, 1.3, 1.45 + i * 0.2), p["frame"])
    for side in (-1, 1):
        cyl("Trailer wheel", 0.55, 0.3, (side * 1.15, 0.9, 0.55), p["rubber"], rot=(0, math.pi / 2, 0), verts=18)
        cyl("Wheel hub", 0.22, 0.34, (side * 1.15, 0.9, 0.55), p["steel"], rot=(0, math.pi / 2, 0), verts=10)
    beam("Drawbar", (0, -1.9, 0.95), (0, -2.9, 0.75), 0.18, p["frame"])
    cyl("Jockey wheel", 0.2, 0.12, (0, -2.8, 0.2), p["rubber"], rot=(0, math.pi / 2, 0), verts=10)
    for x, y in ((-1.05, -1.6), (1.05, -1.6), (-1.05, 2.4), (1.05, 2.4)):
        beam("Outrigger", (x * 0.7, y, 0.9), (x * 1.5, y * 1.05, 0.25), 0.1, p["steel"])
        box("Outrigger pad", (0.4, 0.4, 0.06), (x * 1.5, y * 1.05, 0.05), p["frame"])
    cyl("Mast base", 0.2, 0.8, (0, -0.2, 2.1), p["steel"], verts=10)
    cyl("Mast mid", 0.15, 4.0, (0, -0.2, 4.6), p["steel"], verts=10)
    cyl("Mast top", 0.1, 4.0, (0, -0.2, 8.4), p["steel"], verts=10)
    box("Lamp head frame", (2.6, 0.18, 0.18), (0, -0.2, 10.35), p["frame"])
    for i in range(4):
        x = -0.95 + i * 0.63
        box("Floodlight", (0.5, 0.3, 0.4), (x, -0.3, 10.1), p["frame"])
        box("Lamp lens", (0.4, 0.05, 0.3), (x, -0.5, 10.1), p["lamp"])
    export("light_tower")


def pickup_truck():
    """Site utility pickup: 2.4 × 6.2 footprint, ~2.4 tall with beacon mast. Front is -Y."""
    p = palette()
    white = mat("Site vehicle white", srgb(0xe6e6e0), 0.2, 0.4)
    stripe = mat("Reflective stripe", srgb(0xd9702a), 0.0, 0.5)
    box("Chassis", (2.0, 5.8, 0.4), (0, 0, 0.85), p["frame"])
    box("Lower body", (2.2, 5.6, 0.7), (0, 0, 1.2), white, bevel=0.1)
    box("Cab", (2.1, 2.4, 1.0), (0, -0.9, 1.95), white, bevel=0.14)
    box("Windscreen", (1.9, 0.06, 0.7), (0, -2.1, 2.0), p["glass"], rot=(0.35, 0, 0))
    for side in (-1, 1):
        box("Side window", (0.05, 1.7, 0.65), (side * 1.06, -0.9, 2.0), p["glass"])
    box("Rear cab window", (1.7, 0.05, 0.55), (0, 0.32, 2.0), p["glass"])
    box("Load bed floor", (2.1, 2.5, 0.12), (0, 1.9, 1.45), p["frame"])
    for side in (-1, 1):
        box("Bed side", (0.1, 2.5, 0.65), (side * 1.05, 1.9, 1.8), white)
    box("Tailgate", (2.1, 0.1, 0.65), (0, 3.1, 1.8), white)
    box("Headboard", (2.1, 0.1, 0.8), (0, 0.65, 1.9), white)
    box("Bull bar", (1.9, 0.12, 0.7), (0, -2.95, 1.2), p["frame"])
    box("Door stripe", (2.24, 3.6, 0.14), (0, 0.2, 1.3), stripe)
    for side in (-1, 1):
        for y in (-1.9, 1.9):
            cyl("Wheel", 0.5, 0.36, (side * 1.0, y, 0.5), p["rubber"], rot=(0, math.pi / 2, 0), verts=18)
            cyl("Wheel hub", 0.24, 0.4, (side * 1.0, y, 0.5), p["steel"], rot=(0, math.pi / 2, 0), verts=10)
        box("Headlamp", (0.4, 0.08, 0.2), (side * 0.78, -2.84, 1.45), p["lamp"])
    box("Roof light bar", (1.5, 0.3, 0.12), (0, -0.9, 2.5), p["frame"])
    box("Beacon", (0.3, 0.3, 0.18), (0.6, -0.9, 2.62), p["red"])
    beam("Whip mast", (-0.9, 0.5, 1.6), (-0.9, 0.5, 4.0), 0.04, p["steel"])
    box("Safety flag", (0.5, 0.03, 0.35), (-0.65, 0.5, 3.8), p["paint"])
    export("pickup_truck")


def fuel_tank():
    """Bunded diesel storage: 8 × 16 footprint, horizontal tank on saddles, ~4.5 tall."""
    p = palette()
    tank = mat("Tank white", srgb(0xd9ddd8), 0.3, 0.5)
    box("Bund floor", (8.0, 16.0, 0.2), (0, 0, 0.1), p["concrete"])
    for side in (-1, 1):
        box("Bund wall long", (0.35, 16.0, 1.1), (side * 3.82, 0, 0.7), p["concrete"])
    for end in (-1, 1):
        box("Bund wall end", (8.0, 0.35, 1.1), (0, end * 7.82, 0.7), p["concrete"])
    for y in (-4.5, 4.5):
        box("Saddle", (3.4, 0.5, 1.0), (0, y, 0.75), p["frame"])
    cyl("Tank shell", 1.55, 11.0, (0, 0, 2.4), tank, rot=(math.pi / 2, 0, 0), verts=28)
    for end in (-1, 1):
        cyl("Tank dome", 1.55, 0.5, (0, end * 5.6, 2.4), tank, rot=(math.pi / 2, 0, 0), verts=28, radius2=1.1)
    for y in (-3.0, 0.0, 3.0):
        torus("Tank band", 1.56, 0.06, (0, y, 2.4), p["steel"], rot=(math.pi / 2, 0, 0), major_seg=28, minor_seg=6)
    cyl("Manway", 0.42, 0.25, (0, 0, 4.1), p["steel"], verts=14)
    beam("Ladder rail A", (1.5, -4.3, 0.3), (0.5, -4.3, 3.9), 0.06, p["rail"])
    beam("Ladder rail B", (1.1, -4.3, 0.3), (0.2, -4.3, 3.9), 0.06, p["rail"])
    for i in range(8):
        z = 0.7 + i * 0.4
        box("Ladder rung", (0.5, 0.05, 0.05), (1.05 - i * 0.1, -4.3, z), p["rail"])
    box("Pump skid", (1.6, 1.2, 0.8), (-2.2, -6.2, 0.6), p["frame"])
    cyl("Dispenser", 0.3, 1.5, (-2.2, -6.2, 1.5), p["paint"], verts=12)
    pipe("Transfer pipe", (-1.6, -5.0, 1.0), (-2.2, -6.2, 1.0), 0.07, p["steel"])
    export("fuel_tank")


def power_pylon():
    """Lattice transmission pylon, 6 × 6 base, ~19 tall, two cross-arms with insulator strings."""
    p = palette()
    steel = mat("Galvanised steel", srgb(0x9aa3a6), 0.7, 0.45)
    glass = mat("Insulator cap", srgb(0x7c9a8c), 0.1, 0.2)
    legs = [(-2.4, -2.4), (2.4, -2.4), (2.4, 2.4), (-2.4, 2.4)]
    top = 15.0
    for lx, ly in legs:
        beam("Pylon leg", (lx, ly, 0.0), (lx * 0.22, ly * 0.22, top), 0.18, steel)
        box("Footing", (0.9, 0.9, 0.3), (lx, ly, 0.15), p["concrete"])
    levels = [0.0, 3.5, 7.0, 10.5, 14.0]
    for z0, z1 in zip(levels[:-1], levels[1:]):
        k0, k1 = 1.0 - 0.78 * z0 / top, 1.0 - 0.78 * z1 / top
        for i, (lx, ly) in enumerate(legs):
            nx, ny = legs[(i + 1) % 4]
            beam("Brace", (lx * k0, ly * k0, z0), (nx * k1, ny * k1, z1), 0.07, steel)
            beam("Brace", (nx * k0, ny * k0, z0), (lx * k1, ly * k1, z1), 0.07, steel)
            beam("Ring", (lx * k1, ly * k1, z1), (nx * k1, ny * k1, z1), 0.08, steel)
    for z, span in ((13.2, 5.8), (16.2, 4.2)):
        beam("Cross-arm", (-span, 0, z), (span, 0, z), 0.2, steel)
        beam("Arm brace", (-span, 0, z), (0, 0, z + 1.4), 0.07, steel)
        beam("Arm brace", (span, 0, z), (0, 0, z + 1.4), 0.07, steel)
        for x in (-span + 0.2, 0.0, span - 0.2):
            if z > 16 and x == 0.0:
                continue
            for k in range(5):
                cyl("Insulator disc", 0.2, 0.08, (x, 0, z - 0.3 - k * 0.2), glass, verts=10)
            cyl("Clamp", 0.12, 0.3, (x, 0, z - 1.4), steel, verts=8)
    beam("Earth-wire mast", (0, 0, top), (0, 0, 19.0), 0.1, steel)
    export("power_pylon")

BUILDERS = {
    "light_tower": light_tower,
    "pickup_truck": pickup_truck,
    "fuel_tank": fuel_tank,
    "power_pylon": power_pylon,
    "transformer": transformer,
    "shipping_container": shipping_container,
    "bulk_bag_stack": bulk_bag_stack,
    "flotation_cell": flotation_cell,
    "process_tank": process_tank,
    "admin_lab_building": admin_lab_building,
    "heavy_vehicle_workshop": heavy_vehicle_workshop,
    "rom_feed_station": rom_feed_station,
    "conveyor_module": conveyor_module,
    "haul_truck": haul_truck,
    "excavator": excavator,
    "dozer": dozer,
    "ball_mill": ball_mill,
    "cone_crusher": cone_crusher,
    "thickener": thickener,
    "filter_press": filter_press,
}

if __name__ == "__main__":
    os.makedirs(OUT_DIR, exist_ok=True)
    for model_name, build in BUILDERS.items():
        if ONLY and model_name not in ONLY:
            continue
        reset()
        _MATERIALS.clear()
        bpy.context.scene.cursor.location = (0, 0, 0)
        build()
