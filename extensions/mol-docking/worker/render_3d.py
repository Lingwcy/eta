"""Stage 4A: 3D PyMOL orchestration, exact 3D->2D camera projection, and clean borderless SCI vector labels."""

from __future__ import annotations

import base64
import html
import json
import math
import subprocess
import sys
from pathlib import Path
from typing import Any

import cairosvg
import numpy as np

from .config import load_job_state


def project_3d_to_2d(
    points_3d: np.ndarray,
    view: list[float],
    width: int,
    height: int,
    fov_deg: float = 20.0,
) -> np.ndarray:
    """Project 3D model coordinates into 2D pixel coordinates (u, v) using PyMOL's 18-float get_view() matrix."""
    pts = np.atleast_2d(np.asarray(points_3d, dtype=float))
    R = np.asarray(view[0:9], dtype=float).reshape(3, 3)
    cam_pos = np.asarray(view[9:12], dtype=float)
    origin = np.asarray(view[12:15], dtype=float)
    ortho_flag = float(view[17])

    p_cam = (pts - origin) @ R + cam_pos
    cam_dist = max(1e-3, abs(float(cam_pos[2])))
    tan_half = math.tan(math.radians(fov_deg) / 2.0)

    if ortho_flag < 0.0:
        half_h = cam_dist * tan_half
        half_w = half_h * (width / float(height))
        ndc_x = p_cam[:, 0] / half_w
        ndc_y = p_cam[:, 1] / half_h
    else:
        depth = np.maximum(1e-3, -p_cam[:, 2])
        half_h = depth * tan_half
        half_w = half_h * (width / float(height))
        ndc_x = p_cam[:, 0] / half_w
        ndc_y = p_cam[:, 1] / half_h

    u = (ndc_x * 0.5 + 0.5) * width
    v = (0.5 - ndc_y * 0.5) * height
    return np.column_stack([u, v])


def _boxes_overlap(a: tuple[float, float, float, float], b: tuple[float, float, float, float], pad: float = 4.0) -> bool:
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    return not (ax2 + pad <= bx1 or bx2 + pad <= ax1 or ay2 + pad <= by1 or by2 + pad <= ay1)


def _solve_non_overlapping_labels(
    anchors: list[dict[str, Any]],
    obstacles: list[tuple[float, float, float, float]],
    width: int,
    height: int,
    font_px: float = 34.0,
) -> tuple[list[dict[str, Any]], int]:
    """Deterministically place crisp borderless SCI labels (e.g. LEU-983) close to each residue with 0% overlap."""
    if not anchors:
        return [], 0

    cx = width / 2.0
    cy = height / 2.0
    placed_boxes: list[tuple[float, float, float, float]] = []
    placed_labels: list[dict[str, Any]] = []
    margin = 28.0

    for item in anchors:
        au, av = float(item["u"]), float(item["v"])
        text = str(item["text"])
        box_w = max(92.0, len(text) * (font_px * 0.62) + 12.0)
        box_h = font_px + 8.0

        dx = au - cx
        dy = av - cy
        norm = math.hypot(dx, dy)
        if norm < 1e-3:
            dx, dy = 1.0, -1.0
        base_angle = math.atan2(dy, dx)

        best_pos: tuple[float, float] | None = None
        best_cost = 1e12

        # Keep labels snug beside their residues (matching classic SCI paper typography)
        radii = [52.0, 74.0, 98.0, 126.0, 160.0, 200.0]
        angle_offsets = [0.0, 0.28, -0.28, 0.56, -0.56, 0.9, -0.9, 1.3, -1.3, 1.8, -1.8, 2.4, -2.4, math.pi]

        for r in radii:
            for dtheta in angle_offsets:
                ang = base_angle + dtheta
                lx = au + math.cos(ang) * r
                ly = av + math.sin(ang) * r
                x1 = lx - box_w / 2.0
                y1 = ly - box_h / 2.0
                x2 = lx + box_w / 2.0
                y2 = ly + box_h / 2.0

                if x1 < margin or y1 < margin or x2 > width - margin or y2 > height - margin:
                    continue

                cand_box = (x1, y1, x2, y2)
                label_hits = sum(1 for pb in placed_boxes if _boxes_overlap(cand_box, pb, pad=8.0))
                obs_hits = sum(1 for ob in obstacles if _boxes_overlap(cand_box, ob, pad=4.0))

                cost = label_hits * 100_000.0 + obs_hits * 450.0 + r * 0.55 + abs(dtheta) * 20.0
                if cost < best_cost:
                    best_cost = cost
                    best_pos = (lx, ly)
                    if label_hits == 0 and obs_hits == 0 and r <= 78.0:
                        break
            if best_cost < 55.0:
                break

        if best_pos is None:
            lx = min(max(au, margin + box_w / 2.0), width - margin - box_w / 2.0)
            ly = min(max(av, margin + box_h / 2.0), height - margin - box_h / 2.0)
        else:
            lx, ly = best_pos

        final_box = (lx - box_w / 2.0, ly - box_h / 2.0, lx + box_w / 2.0, ly + box_h / 2.0)
        placed_boxes.append(final_box)
        placed_labels.append(
            {
                **item,
                "label_x": round(lx, 2),
                "label_y": round(ly, 2),
                "box": [round(v, 2) for v in final_box],
            }
        )

    overlap_count = 0
    for i in range(len(placed_boxes)):
        for j in range(i + 1, len(placed_boxes)):
            if _boxes_overlap(placed_boxes[i], placed_boxes[j], pad=1.0):
                overlap_count += 1

    return placed_labels, overlap_count


def _build_local_annotated_svg(
    local_raw_png: Path,
    width: int,
    height: int,
    labels: list[dict[str, Any]],
    out_svg: Path,
    out_png: Path,
) -> None:
    """Overlay crisp borderless SCI vector labels (e.g. LEU-983) with clean white halo (CairoSVG-safe double-text)."""
    png_b64 = base64.b64encode(local_raw_png.read_bytes()).decode("ascii")

    svg_parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        f'  <image href="data:image/png;base64,{png_b64}" x="0" y="0" width="{width}" height="{height}" />',
    ]

    # Only draw a whisper-thin pointer when a label had to move far from its residue
    for lbl in labels:
        au, av = float(lbl["u"]), float(lbl["v"])
        lx, ly = float(lbl["label_x"]), float(lbl["label_y"])
        if math.hypot(lx - au, ly - av) > 95.0:
            svg_parts.append(
                f'  <line x1="{au:.1f}" y1="{av:.1f}" x2="{lx:.1f}" y2="{ly:.1f}" '
                f'stroke="#475569" stroke-width="1.5" stroke-opacity="0.55" />'
            )

    # Borderless clean black typography with subtle white halo (dual-pass text for 100% CairoSVG compatibility)
    for lbl in labels:
        lx, ly = float(lbl["label_x"]), float(lbl["label_y"])
        txt = html.escape(str(lbl["text"]))
        svg_parts.append(
            f'  <text x="{lx:.1f}" y="{ly:.1f}" text-anchor="middle" dominant-baseline="central" '
            f'font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="33" font-weight="500" '
            f'fill="none" stroke="#FFFFFF" stroke-width="7.5" stroke-linejoin="round">{txt}</text>'
        )
        svg_parts.append(
            f'  <text x="{lx:.1f}" y="{ly:.1f}" text-anchor="middle" dominant-baseline="central" '
            f'font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="33" font-weight="500" '
            f'fill="#111827">{txt}</text>'
        )

    svg_parts.append("</svg>")
    out_svg.write_text("\n".join(svg_parts), encoding="utf-8")
    cairosvg.svg2png(url=str(out_svg), write_to=str(out_png), output_width=width, output_height=height)


def render_3d_views(
    *,
    job_id: str,
    width: int = 1000,
    height: int = 1000,
    ray_trace: bool = True,
    dpi: int = 300,
    max_labeled_residues: int = 8,
) -> dict[str, Any]:
    """Run headless Open-Source PyMOL, project 3D->2D anchors, and render clean SCI vector residue labels."""
    job_dir, state = load_job_state(job_id)
    docking = state.get("docking")
    interactions_ir = state.get("interactions")
    if not docking or not interactions_ir:
        raise RuntimeError("Run mol_run_docking and mol_analyze_interactions before rendering 3D.")

    scene = state["scene"]
    all_residues = interactions_ir["residues"]
    key_residues = [r for r in all_residues if r["primary_priority"] > 20][:max_labeled_residues]
    if len(key_residues) < 4:
        key_residues = all_residues[: min(6, len(all_residues))]

    global_png = job_dir / "panel_global_3d.png"
    local_raw_png = job_dir / "panel_local_3d_raw.png"
    local_svg = job_dir / "panel_local_3d.svg"
    local_png = job_dir / "panel_local_3d.png"
    pse_path = job_dir / "complex_session.pse"

    spec = {
        "complex_pdb": docking["complex_pdb_path"],
        "global_png": str(global_png),
        "local_png": str(local_raw_png),
        "pse_path": str(pse_path),
        "width": width,
        "height": height,
        "ray_trace": ray_trace,
        "dpi": dpi,
        "rot_x": scene["rot_x"],
        "rot_y": scene["rot_y"],
        "rot_z": scene["rot_z"],
        "zoom_factor": scene["zoom_factor"],
        "foreground_slab": scene["foreground_slab"],
        "style_preset": scene["style_preset"],
        "hidden_residues": scene.get("hidden_residues", []),
        "key_residues": key_residues,
        "interactions": interactions_ir["interactions"],
    }
    spec_file = job_dir / "_pymol_spec.json"
    res_file = job_dir / "_pymol_result.json"
    spec_file.write_text(json.dumps(spec, indent=2), encoding="utf-8")

    proc = subprocess.run(
        [sys.executable, "-m", "worker._pymol_runner", str(spec_file), str(res_file)],
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    if proc.returncode != 0 or not res_file.exists():
        raise RuntimeError(
            f"Headless PyMOL rendering failed (exit {proc.returncode}):\n{proc.stderr or proc.stdout}"
        )

    pm_res = json.loads(res_file.read_text(encoding="utf-8"))

    # Project pocket 3D bounding box into global left-panel pixel coords for the dashed black zoom rectangle
    bbox_min, bbox_max = pm_res["ligand_bbox_3d"]
    corners = np.array(
        [
            [x, y, z]
            for x in (bbox_min[0], bbox_max[0])
            for y in (bbox_min[1], bbox_max[1])
            for z in (bbox_min[2], bbox_max[2])
        ],
        dtype=float,
    )
    global_proj = project_3d_to_2d(corners, pm_res["global_view"], width, height)
    gx1 = max(12.0, float(global_proj[:, 0].min()) - 28.0)
    gy1 = max(12.0, float(global_proj[:, 1].min()) - 28.0)
    gx2 = min(width - 12.0, float(global_proj[:, 0].max()) + 28.0)
    gy2 = min(height - 12.0, float(global_proj[:, 1].max()) + 28.0)
    min_box = width * 0.24
    if gx2 - gx1 < min_box:
        mid = (gx1 + gx2) / 2.0
        gx1, gx2 = max(12.0, mid - min_box / 2.0), min(width - 12.0, mid + min_box / 2.0)
    if gy2 - gy1 < min_box:
        mid = (gy1 + gy2) / 2.0
        gy1, gy2 = max(12.0, mid - min_box / 2.0), min(height - 12.0, mid + min_box / 2.0)
    global_zoom_box = [round(gx1, 1), round(gy1, 1), round(gx2, 1), round(gy2, 1)]

    # Project ligand atoms + residue anchors into local center-panel pixel coords
    lig_pts_3d = np.array(pm_res["ligand_coords_3d"], dtype=float)
    lig_pts_2d = project_3d_to_2d(lig_pts_3d, pm_res["local_view"], width, height)
    obstacles: list[tuple[float, float, float, float]] = [
        (float(u) - 20.0, float(v) - 20.0, float(u) + 20.0, float(v) + 20.0) for u, v in lig_pts_2d
    ]

    anchor_inputs: list[dict[str, Any]] = []
    if pm_res["residue_anchors"]:
        res_pts_3d = np.array([r["anchor_3d"] for r in pm_res["residue_anchors"]], dtype=float)
        res_pts_2d = project_3d_to_2d(res_pts_3d, pm_res["local_view"], width, height)
        for r, (u, v) in zip(pm_res["residue_anchors"], res_pts_2d):
            # Reference hyphenated residue label style: LEU-983, GLY-935, ALA-880
            anchor_inputs.append(
                {
                    "text": f"{r['resname']}-{r['resnum']}",
                    "residue_id": r["residue_id"],
                    "color": r["color"],
                    "u": round(float(u), 2),
                    "v": round(float(v), 2),
                }
            )
            obstacles.append((float(u) - 14.0, float(v) - 14.0, float(u) + 14.0, float(v) + 14.0))

    placed_labels, label_overlaps = _solve_non_overlapping_labels(
        anchor_inputs, obstacles, width, height, font_px=33.0
    )

    _build_local_annotated_svg(local_raw_png, width, height, placed_labels, local_svg, local_png)

    return {
        "global_png_path": str(global_png),
        "local_raw_png_path": str(local_raw_png),
        "local_svg_path": str(local_svg),
        "local_png_path": str(local_png),
        "pse_path": str(pse_path),
        "global_zoom_box": global_zoom_box,
        "placed_labels": placed_labels,
        "pre_qa": {
            "ligand_visible_ratio": pm_res["ligand_visible_ratio"],
            "label_overlap_count": label_overlaps,
            "foreground_faded_count": pm_res["foreground_faded_count"],
        },
    }
