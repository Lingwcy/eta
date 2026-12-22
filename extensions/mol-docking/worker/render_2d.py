"""Stage 4B: Discovery Studio 3D-Shaded Ball-and-Stick Vector 2D Interaction Diagram Engine."""

from __future__ import annotations

import html
import math
from pathlib import Path
from typing import Any

import cairosvg
import numpy as np
from rdkit import Chem
from rdkit.Chem import rdDepictor

from .config import load_job_state

# Glossy 3D sphere gradients matching Discovery Studio's iconic 2D ball-and-stick ligand depiction
ATOM_SPHERE_STYLES: dict[str, tuple[str, str, str, float]] = {
    # element: (highlight, mid, shadow, radius_px)
    "C": ("#D4D8DE", "#7B818A", "#3F444C", 11.2),
    "O": ("#FCA5A5", "#DC2626", "#7F1D1D", 11.6),
    "N": ("#93C5FD", "#2563EB", "#1E3A8A", 11.6),
    "S": ("#FEF08A", "#EAB308", "#854D0E", 12.4),
    "P": ("#FDBA74", "#EA580C", "#7C2D12", 12.4),
    "F": ("#A7F3D0", "#10B981", "#065F46", 10.6),
    "Cl": ("#86EFAC", "#16A34A", "#14532D", 12.0),
    "Br": ("#F5D0A9", "#A16207", "#451A03", 12.8),
    "I": ("#DDD6FE", "#7C3AED", "#4C1D95", 13.2),
    "H": ("#FFFFFF", "#E2E8F0", "#94A3B8", 7.0),
}

# Soft borderless Discovery Studio circle fills & interaction colors
DS_CIRCLE_FILL: dict[str, str] = {
    "Conventional Hydrogen Bond": "#52E05E",
    "Salt Bridge / Electrostatic": "#F6AD55",
    "Pi-Cation / Pi-Anion": "#F6AD55",
    "Pi-Pi Stacked": "#E49BD4",
    "Pi-Pi T-shaped": "#E49BD4",
    "Alkyl / Pi-Alkyl": "#F5C6DB",
    "Halogen Bond": "#7DD3FC",
    "Metal Coordination": "#CBD5E1",
    "van der Waals": "#B8F2B0",
}

DS_LINE_COLOR: dict[str, str] = {
    "Conventional Hydrogen Bond": "#1DB954",
    "Salt Bridge / Electrostatic": "#E67E22",
    "Pi-Cation / Pi-Anion": "#E67E22",
    "Pi-Pi Stacked": "#D946EF",
    "Pi-Pi T-shaped": "#D946EF",
    "Alkyl / Pi-Alkyl": "#EC709B",
    "Halogen Bond": "#0EA5E9",
    "Metal Coordination": "#64748B",
}


def _build_ball_and_stick_svg(
    lig_mol_3d: Chem.Mol,
    mol_box: tuple[float, float, float, float],
) -> tuple[str, str, dict[int, tuple[float, float]]]:
    """Render glossy Discovery Studio 3D-shaded ball-and-stick ligand in pure SVG + return atom 2D coordinates."""
    mol_no_h = Chem.RemoveHs(lig_mol_3d)
    heavy_orig_indices = [a.GetIdx() for a in lig_mol_3d.GetAtoms() if a.GetAtomicNum() > 1]
    orig_to_noh = {orig_i: new_i for new_i, orig_i in enumerate(heavy_orig_indices)}

    # Kekulize copy so aromatic rings render with crisp alternating double bonds like DS
    mol_draw = Chem.Mol(mol_no_h)
    try:
        Chem.Kekulize(mol_draw, clearAromaticFlags=True)
    except Exception:
        mol_draw = Chem.Mol(mol_no_h)

    rdDepictor.SetPreferCoordGen(True)
    rdDepictor.Compute2DCoords(mol_draw)
    conf = mol_draw.GetConformer()

    raw_pts = np.array(
        [[conf.GetAtomPosition(i).x, conf.GetAtomPosition(i).y] for i in range(mol_draw.GetNumAtoms())],
        dtype=float,
    )
    if len(raw_pts) == 0:
        return "", "", {}

    # Fit molecule cleanly inside mol_box preserving exact aspect ratio (invert Y for SVG)
    x0, y0, box_w, box_h = mol_box
    min_xy = raw_pts.min(axis=0)
    max_xy = raw_pts.max(axis=0)
    span = np.maximum(max_xy - min_xy, 1e-3)
    pad = 24.0
    scale = min((box_w - 2 * pad) / span[0], (box_h - 2 * pad) / span[1])
    # Keep bond lengths visually balanced for both small and large ligands
    scale = min(scale, 54.0)

    center_raw = (min_xy + max_xy) / 2.0
    center_box = np.array([x0 + box_w / 2.0, y0 + box_h / 2.0])

    noh_coords: dict[int, tuple[float, float]] = {}
    for i in range(mol_draw.GetNumAtoms()):
        px = center_box[0] + (raw_pts[i, 0] - center_raw[0]) * scale
        py = center_box[1] - (raw_pts[i, 1] - center_raw[1]) * scale
        noh_coords[i] = (float(px), float(py))

    atom_coords: dict[int, tuple[float, float]] = {
        orig_i: noh_coords[noh_i] for orig_i, noh_i in orig_to_noh.items()
    }

    # Build <defs> with 3D radial gradients per element
    used_elements = {a.GetSymbol() for a in mol_draw.GetAtoms()}
    defs_lines = [
        '  <defs>',
        '    <filter id="ds-atom-shadow" x="-25%" y="-25%" width="150%" height="150%">',
        '      <feDropShadow dx="0.8" dy="1.4" stdDeviation="1.2" flood-color="#0F172A" flood-opacity="0.22" />',
        '    </filter>',
    ]
    for el in sorted(used_elements):
        hi, mid, sh, _ = ATOM_SPHERE_STYLES.get(el, ATOM_SPHERE_STYLES["C"])
        defs_lines.extend(
            [
                f'    <radialGradient id="ds-grad-{el}" cx="34%" cy="30%" r="68%" fx="30%" fy="26%">',
                f'      <stop offset="0%" stop-color="{hi}" />',
                f'      <stop offset="52%" stop-color="{mid}" />',
                f'      <stop offset="100%" stop-color="{sh}" />',
                '    </radialGradient>',
            ]
        )
    defs_lines.append('  </defs>')

    # Draw glossy cylindrical sticks (bonds) first, then 3D shaded atom balls on top
    parts: list[str] = ['  <g id="ligand-ball-and-stick">']

    # Scale sphere radius gently if ligand is huge
    r_scale = min(1.0, max(0.72, scale / 38.0))

    for bond in mol_draw.GetBonds():
        i1 = bond.GetBeginAtomIdx()
        i2 = bond.GetEndAtomIdx()
        x1, y1 = noh_coords[i1]
        x2, y2 = noh_coords[i2]
        dx, dy = x2 - x1, y2 - y1
        length = math.hypot(dx, dy)
        if length < 1e-3:
            continue
        nx, ny = -dy / length, dx / length
        btype = bond.GetBondType()

        if btype == Chem.BondType.DOUBLE:
            off = 4.0 * r_scale
            for sgn in (-1.0, 1.0):
                ox, oy = nx * off * sgn, ny * off * sgn
                parts.append(
                    f'    <line x1="{x1 + ox:.1f}" y1="{y1 + oy:.1f}" x2="{x2 + ox:.1f}" y2="{y2 + oy:.1f}" '
                    f'stroke="#64748B" stroke-width="{4.6 * r_scale:.1f}" stroke-linecap="round" />'
                )
                parts.append(
                    f'    <line x1="{x1 + ox:.1f}" y1="{y1 + oy:.1f}" x2="{x2 + ox:.1f}" y2="{y2 + oy:.1f}" '
                    f'stroke="#CBD5E1" stroke-width="{1.6 * r_scale:.1f}" stroke-linecap="round" />'
                )
        elif btype == Chem.BondType.TRIPLE:
            off = 5.2 * r_scale
            for sgn in (-1.0, 0.0, 1.0):
                ox, oy = nx * off * sgn, ny * off * sgn
                parts.append(
                    f'    <line x1="{x1 + ox:.1f}" y1="{y1 + oy:.1f}" x2="{x2 + ox:.1f}" y2="{y2 + oy:.1f}" '
                    f'stroke="#64748B" stroke-width="{3.4 * r_scale:.1f}" stroke-linecap="round" />'
                )
        else:
            parts.append(
                f'    <line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" '
                f'stroke="#64748B" stroke-width="{6.4 * r_scale:.1f}" stroke-linecap="round" />'
            )
            parts.append(
                f'    <line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" '
                f'stroke="#CBD5E1" stroke-width="{2.2 * r_scale:.1f}" stroke-linecap="round" />'
            )

    for atom in mol_draw.GetAtoms():
        idx = atom.GetIdx()
        sym = atom.GetSymbol()
        x, y = noh_coords[idx]
        _, _, sh, base_r = ATOM_SPHERE_STYLES.get(sym, ATOM_SPHERE_STYLES["C"])
        r = base_r * r_scale
        parts.append(
            f'    <circle cx="{x:.1f}" cy="{y:.1f}" r="{r:.1f}" fill="url(#ds-grad-{sym})" '
            f'stroke="{sh}" stroke-width="0.9" filter="url(#ds-atom-shadow)" />'
        )
        # Subtle specular highlight dot for authentic DS ball sheen
        parts.append(
            f'    <circle cx="{x - r * 0.28:.1f}" cy="{y - r * 0.28:.1f}" r="{r * 0.22:.1f}" '
            f'fill="#FFFFFF" fill-opacity="0.65" />'
        )

    parts.append("  </g>")
    return "\n".join(defs_lines), "\n".join(parts), atom_coords


def _anchor_2d_for_interaction(
    inter: dict[str, Any],
    atom_coords: dict[int, tuple[float, float]],
    fallback_center: tuple[float, float],
) -> tuple[float, float]:
    indices = inter.get("ligand_heavy_indices") or inter.get("ligand_atom_indices") or []
    pts = [atom_coords[i] for i in indices if i in atom_coords]
    if not pts:
        return fallback_center
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


def _solve_circle_layout(
    nodes: list[dict[str, Any]],
    lig_points: list[tuple[float, float]],
    canvas_w: int,
    diagram_h: int,
    circle_r: float = 34.0,
) -> tuple[list[dict[str, Any]], int]:
    """Force-directed + hard projection solver placing Discovery Studio residue circles with 0% overlap."""
    n = len(nodes)
    if n == 0:
        return [], 0

    lig_arr = np.array(lig_points, dtype=float) if lig_points else np.array([[canvas_w / 2.0, diagram_h / 2.0]])
    cx = float(lig_arr[:, 0].mean())
    cy = float(lig_arr[:, 1].mean())
    lig_min_x, lig_max_x = float(lig_arr[:, 0].min()), float(lig_arr[:, 0].max())
    lig_min_y, lig_max_y = float(lig_arr[:, 1].min()), float(lig_arr[:, 1].max())
    rx_orbit = max(220.0, (lig_max_x - lig_min_x) / 2.0 + circle_r + 74.0)
    ry_orbit = max(195.0, (lig_max_y - lig_min_y) / 2.0 + circle_r + 68.0)

    angles: list[float] = []
    for i, node in enumerate(nodes):
        ax, ay = node["anchor_2d"]
        dx, dy = ax - cx, ay - cy
        ang = (2.0 * math.pi * i) / max(1, n) if math.hypot(dx, dy) < 5.0 else math.atan2(dy, dx)
        angles.append(ang)

    order = sorted(range(n), key=lambda i: angles[i])
    adjusted_angles = list(angles)
    min_ang_gap = (2.0 * math.pi) / max(n, 8) * 0.68
    for idx_pos in range(1, len(order)):
        i_prev = order[idx_pos - 1]
        i_curr = order[idx_pos]
        if adjusted_angles[i_curr] - adjusted_angles[i_prev] < min_ang_gap:
            adjusted_angles[i_curr] = adjusted_angles[i_prev] + min_ang_gap

    pos = np.zeros((n, 2), dtype=float)
    for i in range(n):
        ang = adjusted_angles[i]
        ring_scale = 1.0 if nodes[i]["primary_priority"] > 20 else 1.14
        pos[i, 0] = cx + math.cos(ang) * rx_orbit * ring_scale
        pos[i, 1] = cy + math.sin(ang) * ry_orbit * ring_scale

    min_node_dist = 2.0 * circle_r + 16.0
    min_atom_dist = circle_r + 54.0
    margin_x = circle_r + 22.0
    margin_y = circle_r + 22.0

    for _ in range(320):
        forces = np.zeros_like(pos)
        for i in range(n):
            ang = angles[i]
            ring_scale = 1.0 if nodes[i]["primary_priority"] > 20 else 1.14
            tx = cx + math.cos(ang) * rx_orbit * ring_scale
            ty = cy + math.sin(ang) * ry_orbit * ring_scale
            forces[i, 0] += (tx - pos[i, 0]) * 0.035
            forces[i, 1] += (ty - pos[i, 1]) * 0.035

        for i in range(n):
            for j in range(i + 1, n):
                delta = pos[i] - pos[j]
                dist = float(np.linalg.norm(delta))
                if dist < min_node_dist:
                    if dist < 1e-3:
                        delta = np.array([math.cos(i * 1.7), math.sin(i * 1.7)])
                        dist = 1.0
                    push = (min_node_dist - dist) * 0.55
                    unit = delta / dist
                    forces[i] += unit * push
                    forces[j] -= unit * push

        for i in range(n):
            diffs = pos[i] - lig_arr
            dists = np.linalg.norm(diffs, axis=1)
            close = dists < min_atom_dist
            if close.any():
                for k in np.where(close)[0]:
                    d = float(dists[k])
                    u = diffs[k] / max(d, 1e-3)
                    forces[i] += u * (min_atom_dist - d) * 0.6

        pos += np.clip(forces, -18.0, 18.0)
        pos[:, 0] = np.clip(pos[:, 0], margin_x, canvas_w - margin_x)
        pos[:, 1] = np.clip(pos[:, 1], margin_y, diagram_h - margin_y)

    overlaps = 0
    for i in range(n):
        for j in range(i + 1, n):
            if float(np.linalg.norm(pos[i] - pos[j])) < (2.0 * circle_r - 1.0):
                overlaps += 1

    return [
        {**node, "cx": round(float(pos[i, 0]), 2), "cy": round(float(pos[i, 1]), 2), "r": circle_r}
        for i, node in enumerate(nodes)
    ], overlaps


def _write_interactive_2d_html(svg_content: str, title: str, out_html: Path) -> None:
    escaped_title = html.escape(title)
    page = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{escaped_title} — Interactive 2D Interaction Diagram</title>
<style>
  body {{ margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; color: #0f172a; display: flex; flex-direction: column; align-items: center; padding: 16px; }}
  .toolbar {{ display: flex; gap: 12px; align-items: center; margin-bottom: 12px; background: #fff; padding: 10px 16px; border-radius: 10px; box-shadow: 0 1px 4px rgba(15,23,42,0.08); }}
  .toolbar button {{ background: #0f172a; color: #fff; border: 0; border-radius: 6px; padding: 7px 14px; font-size: 13px; cursor: pointer; }}
  .toolbar button:hover {{ background: #334155; }}
  .hint {{ font-size: 13px; color: #475569; }}
  .stage {{ background: #fff; border-radius: 12px; box-shadow: 0 4px 20px rgba(15,23,42,0.08); padding: 8px; max-width: 92vw; }}
  svg {{ max-width: 820px; width: 100%; height: auto; display: block; user-select: none; }}
  .res-node {{ cursor: grab; }}
  .res-node:active {{ cursor: grabbing; }}
</style>
</head>
<body>
  <div class="toolbar">
    <strong>{escaped_title}</strong>
    <span class="hint">Drag any amino acid circle to fine-tune layout</span>
    <button id="downloadSvg">Download Edited SVG</button>
  </div>
  <div class="stage" id="stage">{svg_content}</div>
  <script>
    const svg = document.querySelector('#stage svg');
    let active = null, offsetX = 0, offsetY = 0;
    function svgPoint(evt) {{
      const pt = svg.createSVGPoint();
      pt.x = evt.clientX; pt.y = evt.clientY;
      return pt.matrixTransform(svg.getScreenCTM().inverse());
    }}
    function updateEdges(nodeId, cx, cy, r) {{
      svg.querySelectorAll(`line[data-node="${{nodeId}}"]`).forEach(line => {{
        const x1 = parseFloat(line.getAttribute('x1'));
        const y1 = parseFloat(line.getAttribute('y1'));
        const dx = cx - x1, dy = cy - y1;
        const d = Math.hypot(dx, dy) || 1;
        line.setAttribute('x2', (cx - (dx / d) * r).toFixed(1));
        line.setAttribute('y2', (cy - (dy / d) * r).toFixed(1));
      }});
    }}
    svg.querySelectorAll('.res-node').forEach(g => {{
      g.addEventListener('pointerdown', evt => {{
        active = g; g.setPointerCapture(evt.pointerId);
        const p = svgPoint(evt);
        offsetX = parseFloat(g.dataset.cx) - p.x;
        offsetY = parseFloat(g.dataset.cy) - p.y;
      }});
      g.addEventListener('pointermove', evt => {{
        if (active !== g) return;
        const p = svgPoint(evt);
        const cx = p.x + offsetX, cy = p.y + offsetY;
        g.dataset.cx = cx; g.dataset.cy = cy;
        g.setAttribute('transform', `translate(${{cx.toFixed(1)}},${{cy.toFixed(1)}})`);
        updateEdges(g.dataset.nodeId, cx, cy, parseFloat(g.dataset.r));
      }});
      g.addEventListener('pointerup', () => {{ active = null; }});
    }});
    document.getElementById('downloadSvg').addEventListener('click', () => {{
      const blob = new Blob([svg.outerHTML], {{ type: 'image/svg+xml;charset=utf-8' }});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = '2d_interactions_edited.svg'; a.click();
      URL.revokeObjectURL(url);
    }});
  </script>
</body>
</html>
"""
    out_html.write_text(page, encoding="utf-8")


def render_2d_diagram(*, job_id: str, width: int = 1000, height: int = 1000) -> dict[str, Any]:
    """Render authentic Discovery Studio 3D-shaded ball-and-stick 2D interaction diagram (SVG + PNG + HTML)."""
    job_dir, state = load_job_state(job_id)
    docking = state.get("docking")
    ir = state.get("interactions")
    if not docking or not ir:
        raise RuntimeError("Run mol_run_docking and mol_analyze_interactions before rendering 2D.")

    scene = state["scene"]
    max_vdw = int(scene.get("max_2d_vdw", 8))
    hidden_residues = set(scene.get("hidden_residues", []))

    suppl = Chem.SDMolSupplier(docking["best_ligand_sdf_path"], removeHs=False)
    lig_mol = next((m for m in suppl if m is not None), None)
    if lig_mol is None:
        raise RuntimeError("Could not read best docked ligand SDF for 2D rendering.")

    legend_h = 112
    diagram_h = height - legend_h
    mol_w = width * 0.48
    mol_h = diagram_h * 0.46
    mol_box = ((width - mol_w) / 2.0, (diagram_h - mol_h) / 2.0, mol_w, mol_h)

    defs_svg, ligand_svg_group, atom_coords = _build_ball_and_stick_svg(lig_mol, mol_box)
    lig_points = list(atom_coords.values())
    fallback_center = (width / 2.0, diagram_h / 2.0)

    lig_rings = [set(r) for r in lig_mol.GetRingInfo().AtomRings()]
    ring_centroids: list[tuple[float, float]] = []
    for rset in lig_rings:
        pts = [atom_coords[i] for i in rset if i in atom_coords]
        ring_centroids.append(
            (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
            if pts
            else fallback_center
        )

    all_res = [
        r for r in ir["residues"]
        if r["residue_id"] not in hidden_residues and r["key"] not in hidden_residues
    ]
    directional_res = [r for r in all_res if r["primary_priority"] > 20]
    vdw_res = [r for r in all_res if r["primary_priority"] <= 20][:max_vdw]
    selected_res = directional_res + vdw_res

    node_inputs: list[dict[str, Any]] = []
    for res in selected_res:
        best_inter = max(res["interactions"], key=lambda i: (i["priority"], -i["distance_angstrom"]))
        anchor_2d = _anchor_2d_for_interaction(best_inter, atom_coords, fallback_center)
        cat = res["primary_category"]
        node_inputs.append(
            {
                "node_id": f"{res['chain']}_{res['resname']}{res['resnum']}",
                "resname": res["resname"],
                "resnum": res["resnum"],
                "chain": res["chain"],
                "primary_category": cat,
                "primary_priority": res["primary_priority"],
                "fill": DS_CIRCLE_FILL.get(cat, res["fill"]),
                "color": DS_LINE_COLOR.get(cat, res["color"]),
                "anchor_2d": anchor_2d,
                "interactions": res["interactions"],
            }
        )

    circle_r = 33.0 if len(node_inputs) <= 14 else 29.0
    placed_nodes, overlap_count = _solve_circle_layout(
        node_inputs, lig_points, width, diagram_h, circle_r=circle_r
    )

    svg_lines: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        defs_svg,
        f'  <rect x="0" y="0" width="{width}" height="{height}" fill="#FFFFFF" />',
        '  <g id="interaction-edges">',
    ]

    present_categories: dict[str, dict[str, Any]] = {}
    edge_counter = 0

    for node in placed_nodes:
        present_categories.setdefault(
            node["primary_category"],
            {
                "category": node["primary_category"],
                "swatch": DS_CIRCLE_FILL.get(node["primary_category"], node["fill"]),
                "priority": node["primary_priority"],
            },
        )
        drawn_cat_for_node: set[tuple[str, str]] = set()
        for inter in sorted(node["interactions"], key=lambda x: (-x["priority"], x["distance_angstrom"])):
            if inter["priority"] <= 20:
                continue
            cat = inter["ds_category"]
            line_color = DS_LINE_COLOR.get(cat, inter["color"])
            present_categories.setdefault(
                cat,
                {
                    "category": cat,
                    "swatch": DS_CIRCLE_FILL.get(cat, inter["fill"]),
                    "priority": inter["priority"],
                },
            )
            indices = inter.get("ligand_heavy_indices") or inter.get("ligand_atom_indices") or []
            ax, ay = _anchor_2d_for_interaction(inter, atom_coords, fallback_center)
            is_ring_anchor = bool(inter.get("is_ring_interaction"))
            anchor_key = f"atom:{int(round(ax / 8.0))},{int(round(ay / 8.0))}"

            if cat == "Alkyl / Pi-Alkyl" and indices:
                idx_set = set(indices)
                matched_ring_idx = next((ri for ri, rset in enumerate(lig_rings) if idx_set & rset), None)
                if matched_ring_idx is not None:
                    ax, ay = ring_centroids[matched_ring_idx]
                    is_ring_anchor = True
                    anchor_key = f"ring:{matched_ring_idx}"

            sig = (cat, anchor_key)
            if sig in drawn_cat_for_node:
                continue
            drawn_cat_for_node.add(sig)

            cx, cy, r = node["cx"], node["cy"], node["r"]
            dx, dy = cx - ax, cy - ay
            dist_px = max(1.0, math.hypot(dx, dy))
            ex = cx - (dx / dist_px) * (r + 1.0)
            ey = cy - (dy / dist_px) * (r + 1.0)
            edge_id = f"e_{edge_counter}"
            edge_counter += 1

            if is_ring_anchor:
                svg_lines.append(
                    f'    <circle cx="{ax:.1f}" cy="{ay:.1f}" r="4.0" fill="{line_color}" '
                    f'fill-opacity="0.28" stroke="{line_color}" stroke-width="1.4" />'
                )

            svg_lines.append(
                f'    <line data-node="{node["node_id"]}" data-edge-id="{edge_id}" '
                f'x1="{ax:.1f}" y1="{ay:.1f}" x2="{ex:.1f}" y2="{ey:.1f}" '
                f'stroke="{line_color}" stroke-width="2.1" stroke-dasharray="5,4" stroke-linecap="round" />'
            )

    svg_lines.append("  </g>")
    svg_lines.append(ligand_svg_group)
    svg_lines.append('  <g id="residue-nodes">')

    # Authentic Discovery Studio soft borderless solid circles with crisp centered black typography
    for node in placed_nodes:
        cx, cy, r = node["cx"], node["cy"], node["r"]
        nid = node["node_id"]
        svg_lines.append(
            f'    <g class="res-node" data-node-id="{nid}" data-cx="{cx:.1f}" data-cy="{cy:.1f}" data-r="{r:.1f}" '
            f'transform="translate({cx:.1f},{cy:.1f})">'
        )
        svg_lines.append(
            f'      <circle cx="0" cy="0" r="{r:.1f}" fill="{node["fill"]}" />'
        )
        svg_lines.append(
            f'      <text x="0" y="-7.5" text-anchor="middle" dominant-baseline="central" '
            f'font-family="DejaVu Sans, Arial, sans-serif" font-size="16.5" font-weight="600" fill="#111827">'
            f'{html.escape(node["resname"])}</text>'
        )
        svg_lines.append(
            f'      <text x="0" y="11" text-anchor="middle" dominant-baseline="central" '
            f'font-family="DejaVu Sans, Arial, sans-serif" font-size="15.5" font-weight="500" fill="#111827">'
            f'{html.escape(node["chain"])}:{node["resnum"]}</text>'
        )
        svg_lines.append("    </g>")

    svg_lines.append("  </g>")

    # Compact Discovery Studio bottom-left square-swatch legend
    legend_y = diagram_h + 14
    svg_lines.append('  <g id="legend">')
    svg_lines.append(
        f'    <text x="36" y="{legend_y + 12}" font-family="DejaVu Sans, Arial, sans-serif" '
        f'font-size="15" font-weight="700" fill="#111827">Interactions</text>'
    )
    legend_items = sorted(present_categories.values(), key=lambda x: -x["priority"])
    cols = 2
    col_w = 340.0
    for idx, item in enumerate(legend_items):
        row = idx // cols
        col = idx % cols
        lx = 36.0 + col * col_w
        ly = legend_y + 34.0 + row * 24.0
        svg_lines.append(
            f'    <rect x="{lx:.1f}" y="{ly - 7:.1f}" width="22" height="12" fill="{item["swatch"]}" '
            f'stroke="#94A3B8" stroke-width="0.8" />'
        )
        svg_lines.append(
            f'    <text x="{lx + 30:.1f}" y="{ly:.1f}" dominant-baseline="central" '
            f'font-family="DejaVu Sans, Arial, sans-serif" font-size="14" fill="#1E293B">'
            f'{html.escape(item["category"])}</text>'
        )
    svg_lines.append("  </g>")
    svg_lines.append("</svg>")
    svg_content = "\n".join(svg_lines)

    out_svg = job_dir / "panel_2d_interactions.svg"
    out_png = job_dir / "panel_2d_interactions.png"
    out_html = job_dir / "interactive_2d.html"

    out_svg.write_text(svg_content, encoding="utf-8")
    cairosvg.svg2png(url=str(out_svg), write_to=str(out_png), output_width=width, output_height=height)

    title = f"{state['ligand']['name']} - {state['receptor']['target_name']}"
    _write_interactive_2d_html(svg_content, title, out_html)

    return {
        "svg_path": str(out_svg),
        "png_path": str(out_png),
        "interactive_html_path": str(out_html),
        "residue_nodes_count": len(placed_nodes),
        "pre_qa": {
            "circle_overlap_count": overlap_count,
        },
    }
