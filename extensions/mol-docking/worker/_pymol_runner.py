"""Isolated headless PyMOL subprocess runner (SCI reference style: stick ligand in global view, ultra-translucent background in local view)."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np


STYLE_PRESETS: dict[str, dict[str, Any]] = {
    # Reference Figure A: classic royal-blue protein, bright green ligand sticks, cyan pocket residues
    "sci_blue": {
        "protein_global_color": [0.23, 0.49, 0.74],
        "protein_local_color": [0.40, 0.62, 0.84],
        "ligand_carbon": [0.22, 0.78, 0.24],
        "pocket_carbon": [0.10, 0.80, 0.84],
        "dash_color": "yellow",
    },
    # Reference Figure B: soft sakura-pink protein, indigo-violet ligand sticks, salmon-rose pocket residues
    "sci_pink": {
        "protein_global_color": [0.87, 0.71, 0.77],
        "protein_local_color": [0.90, 0.76, 0.81],
        "ligand_carbon": [0.40, 0.44, 0.79],
        "pocket_carbon": [0.86, 0.55, 0.52],
        "dash_color": "yellow",
    },
    # Reference Figure C: mint-emerald protein, coral-pink ligand sticks, bright cyan pocket residues
    "sci_mint": {
        "protein_global_color": [0.24, 0.82, 0.64],
        "protein_local_color": [0.42, 0.86, 0.72],
        "ligand_carbon": [0.86, 0.54, 0.52],
        "pocket_carbon": [0.10, 0.80, 0.84],
        "dash_color": "yellow",
    },
}

# Backwards-compatible preset aliases
STYLE_ALIASES: dict[str, str] = {
    "nature_pastel": "sci_blue",
    "science_clean": "sci_pink",
    "cell_vibrant": "sci_mint",
}


def _fibonacci_sphere(n: int = 48) -> list[np.ndarray]:
    pts: list[np.ndarray] = []
    phi = math.pi * (3.0 - math.sqrt(5.0))
    for i in range(n):
        y = 1.0 - (i / float(max(1, n - 1))) * 2.0
        radius = math.sqrt(max(0.0, 1.0 - y * y))
        theta = phi * i
        pts.append(np.array([math.cos(theta) * radius, y, math.sin(theta) * radius], dtype=float))
    return pts


def _look_rotation(forward: np.ndarray) -> np.ndarray:
    back = forward / (np.linalg.norm(forward) + 1e-12)
    world_up = np.array([0.0, 1.0, 0.0])
    if abs(float(np.dot(back, world_up))) > 0.95:
        world_up = np.array([1.0, 0.0, 0.0])
    right = np.cross(world_up, back)
    right /= np.linalg.norm(right) + 1e-12
    up = np.cross(back, right)
    up /= np.linalg.norm(up) + 1e-12
    return np.column_stack([right, up, back])


def _choose_optimal_viewpoint(
    lig_coords: np.ndarray,
    key_res_coords: np.ndarray,
    other_ca_coords: np.ndarray,
) -> tuple[np.ndarray, float]:
    """Compute Viewpoint-Entropy optimal camera orientation minimizing foreground occlusion and maximizing clarity."""
    center = lig_coords.mean(axis=0)
    lig_rel = lig_coords - center
    lig_radius = float(np.linalg.norm(lig_rel, axis=1).max()) + 1.5
    res_rel = (key_res_coords - center) if len(key_res_coords) > 0 else np.zeros((0, 3))
    other_rel = (other_ca_coords - center) if len(other_ca_coords) > 0 else np.zeros((0, 3))

    candidates = _fibonacci_sphere(48)
    if len(lig_rel) >= 3:
        _, _, vt = np.linalg.svd(lig_rel, full_matrices=False)
        for v in vt:
            candidates.append(v)
            candidates.append(-v)

    best_score = -1e9
    best_R = _look_rotation(np.array([0.0, 0.0, 1.0]))
    best_occ_ratio = 0.0

    for vec in candidates:
        R = _look_rotation(vec)
        lig_cam = lig_rel @ R
        lig_spread = float(np.std(lig_cam[:, 0]) + np.std(lig_cam[:, 1]))

        res_score = 0.0
        if len(res_rel) > 1:
            res_cam = res_rel @ R
            xy = res_cam[:, :2]
            diff = xy[:, None, :] - xy[None, :, :]
            dmat = np.linalg.norm(diff, axis=2) + np.eye(len(xy)) * 999.0
            min_sep = float(dmat.min(axis=1).mean())
            front_bias = float(np.clip(res_cam[:, 2], -6.0, 6.0).mean()) * 0.15
            res_score = min_sep * 0.9 + front_bias

        occ_penalty = 0.0
        occ_count = 0
        if len(other_rel) > 0:
            other_cam = other_rel @ R
            in_front = other_cam[:, 2] > 1.5
            if in_front.any():
                front_xy = other_cam[in_front, :2]
                r_xy = np.linalg.norm(front_xy, axis=1)
                blocking = r_xy < (lig_radius + 3.0)
                occ_count = int(blocking.sum())
                occ_penalty = occ_count * 2.5

        total = lig_spread * 1.4 + res_score - occ_penalty
        if total > best_score:
            best_score = total
            best_R = R
            best_occ_ratio = min(1.0, occ_count / max(1.0, len(lig_coords)))

    return best_R, max(0.0, 1.0 - best_occ_ratio)


def _euler_matrix(rx_deg: float, ry_deg: float, rz_deg: float) -> np.ndarray:
    rx, ry, rz = math.radians(rx_deg), math.radians(ry_deg), math.radians(rz_deg)
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]], dtype=float)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], dtype=float)
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]], dtype=float)
    return Rz @ Ry @ Rx


def run_pymol_render(spec: dict[str, Any]) -> dict[str, Any]:
    import pymol
    from pymol import cmd

    pymol.finish_launching(["pymol", "-cq"])
    cmd.reinitialize()

    complex_pdb = spec["complex_pdb"]
    global_png = spec["global_png"]
    local_png = spec["local_png"]
    pse_path = spec["pse_path"]
    width = int(spec.get("width", 1000))
    height = int(spec.get("height", 1000))
    ray_trace = bool(spec.get("ray_trace", True))
    dpi = int(spec.get("dpi", 300))

    raw_preset = str(spec.get("style_preset", "sci_blue"))
    preset_key = STYLE_ALIASES.get(raw_preset, raw_preset)
    preset = STYLE_PRESETS.get(preset_key, STYLE_PRESETS["sci_blue"])

    rot_x = float(spec.get("rot_x", 0.0))
    rot_y = float(spec.get("rot_y", 0.0))
    rot_z = float(spec.get("rot_z", 0.0))
    zoom_factor = float(spec.get("zoom_factor", 1.0))
    fg_slab = float(spec.get("foreground_slab", 4.5))
    hidden_residues = set(spec.get("hidden_residues", []))

    key_residues: list[dict[str, Any]] = spec.get("key_residues", [])
    interactions: list[dict[str, Any]] = spec.get("interactions", [])

    cmd.load(complex_pdb, "complex")
    cmd.remove("solvent")
    cmd.select("lig", "resn LIG or chain Z")
    cmd.select("prot", "polymer.protein and not lig")

    cmd.set_color("eta_prot_global", preset["protein_global_color"])
    cmd.set_color("eta_prot_local", preset["protein_local_color"])
    cmd.set_color("eta_lig_c", preset["ligand_carbon"])
    cmd.set_color("eta_pocket_c", preset["pocket_carbon"])

    # Clean glossy PyMOL SCI publication lighting (matches classic PyMOL ray_trace_mode=0 glossy helices)
    cmd.bg_color("white")
    cmd.set("ray_opaque_background", 1)
    cmd.set("ray_shadows", 0)
    cmd.set("fog", 0)
    cmd.set("depth_cue", 0)
    cmd.set("antialias", 2 if ray_trace else 1)
    cmd.set("ray_trace_mode", 0)
    cmd.set("ambient", 0.35)
    cmd.set("direct", 0.55)
    cmd.set("reflect", 0.45)
    cmd.set("specular", 0.55)
    cmd.set("shininess", 25.0)
    cmd.set("cartoon_fancy_helices", 1)
    cmd.set("cartoon_smooth_loops", 1)
    cmd.set("cartoon_flat_sheets", 1)
    cmd.set("cartoon_side_chain_helper", 1)
    cmd.set("valence", 1)
    cmd.set("stick_radius", 0.19)
    cmd.set("stick_h_scale", 0.75)
    cmd.set("dash_gap", 0.32)
    cmd.set("dash_length", 0.24)
    cmd.set("dash_radius", 0.06)
    cmd.set("orthoscopic", 1)
    cmd.set("field_of_view", 20.0)

    lig_coords = np.array(cmd.get_coords("lig and not elem H"), dtype=float)
    if len(lig_coords) == 0:
        lig_coords = np.array(cmd.get_coords("lig"), dtype=float)
    lig_center = lig_coords.mean(axis=0)
    lig_min = lig_coords.min(axis=0)
    lig_max = lig_coords.max(axis=0)

    # ---------- 1) GLOBAL OVERVIEW (LEFT PANEL) ----------
    # Classic SCI style: crisp glossy cartoon + pure STICKS ligand skeleton (no bulky spheres!)
    cmd.hide("everything")
    cmd.show("cartoon", "prot")
    cmd.color("eta_prot_global", "prot")
    cmd.set("cartoon_transparency", 0.0, "prot")

    cmd.show("sticks", "lig and not elem H")
    cmd.set("stick_radius", 0.24, "lig")
    cmd.color("eta_lig_c", "lig and elem C")
    cmd.util.cnc("lig")

    cmd.orient("prot")
    # Ensure ligand faces the camera cleanly on global view
    view_g = list(cmd.get_view())
    R_g = np.array(view_g[0:9], dtype=float).reshape(3, 3)
    origin_g = np.array(view_g[12:15], dtype=float)
    lig_cam_g = (lig_center - origin_g) @ R_g
    if lig_cam_g[2] < -1.0:
        cmd.turn("y", 180)
    cmd.zoom("prot", buffer=2.2)
    global_view = list(cmd.get_view())

    if ray_trace:
        cmd.ray(width, height)
    cmd.png(global_png, width=width, height=height, dpi=dpi, ray=0)

    # ---------- 2) LOCAL POCKET VIEW (CENTER PANEL) ----------
    # Ultra-translucent ghost protein cartoon so ligand sticks + key residue sticks + yellow dashes pop clearly!
    cmd.hide("everything")
    cmd.show("cartoon", "prot")
    cmd.color("eta_prot_local", "prot")
    cmd.set("cartoon_transparency", 0.78, "prot")
    cmd.set("stick_radius", 0.20, "lig")

    shown_residues = [
        r for r in key_residues
        if r["residue_id"] not in hidden_residues and r["key"] not in hidden_residues
    ]
    key_res_nums = {(str(r["chain"]), int(r["resnum"])) for r in shown_residues}

    if shown_residues:
        sel_expr = " or ".join(
            f"(prot and chain {r['chain']} and resi {r['resnum']})" for r in shown_residues
        )
        cmd.select("pocket_res", sel_expr)
        cmd.show("sticks", "pocket_res and not elem H")
        cmd.set("stick_radius", 0.17, "pocket_res")
        cmd.color("eta_pocket_c", "pocket_res and elem C")
        cmd.util.cnc("pocket_res")
    else:
        cmd.select("pocket_res", "byres (prot within 4.0 of lig)")
        cmd.show("sticks", "pocket_res and not elem H")
        cmd.set("stick_radius", 0.17, "pocket_res")
        cmd.color("eta_pocket_c", "pocket_res and elem C")
        cmd.util.cnc("pocket_res")

    # Ligand pure heavy-atom sticks (clean aromatic double bonds visible via valence=1)
    cmd.show("sticks", "lig and not elem H")
    cmd.color("eta_lig_c", "lig and elem C")
    cmd.util.cnc("lig")

    # Classic SCI yellow dashed interaction lines (1 line per key residue-ligand interaction, max 12 clean dashes)
    drawn_lines: list[dict[str, Any]] = []
    seen_res_dash: dict[str, int] = {}
    for idx, inter in enumerate(interactions):
        if inter["residue_id"] in hidden_residues:
            continue
        if inter["priority"] <= 20:
            continue
        # Cap at 2 dashed lines per residue so the 3D pocket stays crisp and uncluttered
        res_key = inter["residue_id"]
        if seen_res_dash.get(res_key, 0) >= 2:
            continue
        seen_res_dash[res_key] = seen_res_dash.get(res_key, 0) + 1

        p1 = inter["ligand_anchor_3d"]
        p2 = inter["protein_anchor_3d"]
        d1 = f"_pa_{idx}"
        d2 = f"_pb_{idx}"
        dobj = f"inter_{idx}"
        cmd.pseudoatom(d1, pos=p1)
        cmd.pseudoatom(d2, pos=p2)
        cmd.distance(dobj, d1, d2)
        cmd.hide("everything", f"{d1} or {d2}")
        cmd.hide("labels", dobj)
        cmd.color(preset["dash_color"], dobj)
        drawn_lines.append(
            {
                "residue_id": res_key,
                "ds_category": inter["ds_category"],
                "distance_angstrom": inter["distance_angstrom"],
                "p1": p1,
                "p2": p2,
            }
        )

    res_anchor_coords: list[list[float]] = []
    res_label_anchors: list[dict[str, Any]] = []
    for r in shown_residues:
        sel = f"prot and chain {r['chain']} and resi {r['resnum']} and not elem H"
        rc = cmd.get_coords(sel)
        if rc is not None and len(rc) > 0:
            dists = np.linalg.norm(rc - lig_center, axis=1)
            anchor = rc[int(dists.argmax())].tolist()
        else:
            anchor = r["anchor_3d"]
        res_anchor_coords.append(anchor)
        res_label_anchors.append(
            {
                "residue_id": r["residue_id"],
                "resname": r["resname"],
                "resnum": r["resnum"],
                "chain": r["chain"],
                "primary_category": r["primary_category"],
                "color": r["stroke"],
                "anchor_3d": [round(float(x), 3) for x in anchor],
            }
        )

    other_ca_coords: list[list[float]] = []
    other_ca_meta: list[tuple[str, int, np.ndarray]] = []
    model_ca = cmd.get_model("prot and name CA")
    for atom in model_ca.atom:
        rc_pair = (str(atom.chain), int(atom.resi)) if atom.resi.lstrip("-").isdigit() else (str(atom.chain), -9999)
        if rc_pair not in key_res_nums:
            coord = np.array(atom.coord, dtype=float)
            other_ca_coords.append(coord.tolist())
            other_ca_meta.append((rc_pair[0], rc_pair[1], coord))

    base_R, est_visibility = _choose_optimal_viewpoint(
        lig_coords,
        np.array(res_anchor_coords, dtype=float) if res_anchor_coords else np.zeros((0, 3)),
        np.array(other_ca_coords, dtype=float) if other_ca_coords else np.zeros((0, 3)),
    )
    final_R = base_R @ _euler_matrix(rot_x, rot_y, rot_z)

    focus_pts = np.vstack([lig_coords, np.array(res_anchor_coords, dtype=float)]) if res_anchor_coords else lig_coords
    focus_center = focus_pts.mean(axis=0)
    focus_radius = float(np.linalg.norm(focus_pts - focus_center, axis=1).max())
    fov_rad = math.radians(20.0)
    cam_dist = max(22.0, (focus_radius * 1.45) / math.tan(fov_rad / 2.0)) / max(0.5, min(2.0, zoom_factor))
    clip_front = max(1.0, cam_dist - focus_radius * 2.4)
    clip_back = cam_dist + focus_radius * 3.0

    local_view = (
        final_R.flatten().tolist()
        + [0.0, 0.0, -cam_dist]
        + focus_center.tolist()
        + [clip_front, clip_back, -20.0]
    )
    cmd.set_view(local_view)

    # Fade foreground blocking helices even further (90% transparent) so ligand is completely unobstructed
    lig_cam = (lig_coords - focus_center) @ final_R
    lig_z_front = float(lig_cam[:, 2].min())
    lig_xy_rad = float(np.linalg.norm(lig_cam[:, :2], axis=1).max()) + fg_slab
    fg_res_set: set[tuple[str, int]] = set()
    for ch, rnum, coord in other_ca_meta:
        c_cam = (coord - focus_center) @ final_R
        if c_cam[2] > lig_z_front + 1.5 and float(np.linalg.norm(c_cam[:2])) < lig_xy_rad:
            fg_res_set.add((ch, rnum))

    if fg_res_set:
        fg_expr = " or ".join(
            f"(prot and chain {ch} and resi {rn})" for ch, rn in sorted(fg_res_set) if rn != -9999
        )
        if fg_expr:
            cmd.set("cartoon_transparency", 0.90, fg_expr)

    cmd.save(pse_path)

    final_local_view = list(cmd.get_view())
    if ray_trace:
        cmd.ray(width, height)
    cmd.png(local_png, width=width, height=height, dpi=dpi, ray=0)

    # Deterministic Pre-QA visibility check
    ligand_visible_ratio = est_visibility
    try:
        cmd.set("ray_shadows", 0)
        cmd.set("ambient", 1.0)
        cmd.set("direct", 0.0)
        cmd.set("spec_reflect", 0.0)
        cmd.set("cartoon_transparency", 0.0, "prot")
        if fg_res_set:
            fg_expr = " or ".join(
                f"(prot and chain {ch} and resi {rn})" for ch, rn in sorted(fg_res_set) if rn != -9999
            )
            if fg_expr:
                cmd.hide("cartoon", fg_expr)
        cmd.color("black", "prot")
        cmd.color("red", "lig")
        cmd.hide("dashes")
        cmd.hide("sticks", "pocket_res")
        mask_path = str(Path(local_png).with_name("_lig_mask.png"))
        cmd.png(mask_path, width=240, height=240, ray=0)
        from PIL import Image

        arr = np.asarray(Image.open(mask_path).convert("RGB"))
        red_mask = (arr[:, :, 0] > 140) & (arr[:, :, 1] < 90) & (arr[:, :, 2] < 90)
        vis_pixels = int(red_mask.sum())
        cmd.hide("cartoon", "prot")
        mask_only_path = str(Path(local_png).with_name("_lig_only_mask.png"))
        cmd.png(mask_only_path, width=240, height=240, ray=0)
        arr_only = np.asarray(Image.open(mask_only_path).convert("RGB"))
        red_only = (arr_only[:, :, 0] > 140) & (arr_only[:, :, 1] < 90) & (arr_only[:, :, 2] < 90)
        total_pixels = max(1, int(red_only.sum()))
        ligand_visible_ratio = round(min(1.0, vis_pixels / float(total_pixels)), 3)
        Path(mask_path).unlink(missing_ok=True)
        Path(mask_only_path).unlink(missing_ok=True)
    except Exception:
        ligand_visible_ratio = round(float(est_visibility), 3)

    return {
        "global_view": global_view,
        "local_view": final_local_view,
        "width": width,
        "height": height,
        "ligand_coords_3d": [[round(float(x), 3) for x in p] for p in lig_coords],
        "ligand_bbox_3d": [
            [round(float(x), 3) for x in (lig_min - 2.2)],
            [round(float(x), 3) for x in (lig_max + 2.2)],
        ],
        "residue_anchors": res_label_anchors,
        "drawn_lines": drawn_lines,
        "foreground_faded_count": len(fg_res_set),
        "ligand_visible_ratio": ligand_visible_ratio,
    }


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit("Usage: python -m worker._pymol_runner <spec.json> <result.json>")
    spec_file = Path(sys.argv[1])
    out_file = Path(sys.argv[2])
    spec = json.loads(spec_file.read_text(encoding="utf-8"))
    res = run_pymol_render(spec)
    out_file.write_text(json.dumps(res, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
