"""Stage 5: Classic SCI Publication Triptych Composer (black dashed zoom box + solid zoom connectors + clean bottom caption)."""

from __future__ import annotations

import base64
import html
import re
from pathlib import Path
from typing import Any

import cairosvg

from .config import load_job_state, save_job_state


def _extract_svg_defs_and_body(svg_text: str) -> tuple[str, str]:
    defs_match = re.search(r"<defs>.*?</defs>", svg_text, flags=re.DOTALL)
    defs = defs_match.group(0) if defs_match else ""
    inner = re.sub(r"^.*?<svg[^>]*>", "", svg_text, count=1, flags=re.DOTALL)
    inner = re.sub(r"</svg>\s*$", "", inner, count=1, flags=re.DOTALL)
    if defs:
        inner = inner.replace(defs, "", 1)
    return defs, inner


def _write_molstar_html(complex_pdb: Path, title: str, subtitle: str, out_html: Path) -> None:
    pdb_b64 = base64.b64encode(complex_pdb.read_bytes()).decode("ascii")
    escaped_title = html.escape(title)
    escaped_sub = html.escape(subtitle)
    doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{escaped_title} — Interactive 3D (Mol*)</title>
<link rel="stylesheet" type="text/css" href="https://cdn.jsdelivr.net/npm/molstar@4.10.0/build/viewer/molstar.css" />
<style>
  html, body {{ margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }}
  #topbar {{ position: fixed; top: 12px; left: 12px; z-index: 20; background: rgba(255,255,255,0.92); backdrop-filter: blur(8px); padding: 8px 14px; border-radius: 10px; box-shadow: 0 2px 12px rgba(15,23,42,0.12); }}
  #topbar h1 {{ margin: 0; font-size: 14px; color: #0f172a; }}
  #topbar p {{ margin: 2px 0 0; font-size: 12px; color: #475569; }}
  #app {{ position: absolute; inset: 0; }}
</style>
</head>
<body>
  <div id="topbar">
    <h1>{escaped_title}</h1>
    <p>{escaped_sub}</p>
  </div>
  <div id="app"></div>
  <script src="https://cdn.jsdelivr.net/npm/molstar@4.10.0/build/viewer/molstar.js"></script>
  <script>
    (async function () {{
      const viewer = await molstar.Viewer.create('app', {{
        layoutIsExpanded: false,
        layoutShowControls: true,
        layoutShowRemoteState: false,
        layoutShowSequence: true,
        layoutShowLog: false,
        viewportShowExpand: true,
        viewportShowSelectionMode: false,
      }});
      const pdbText = atob("{pdb_b64}");
      await viewer.loadStructureFromData(pdbText, 'pdb', {{ dataLabel: "{escaped_title}" }});
    }})();
  </script>
</body>
</html>
"""
    out_html.write_text(doc, encoding="utf-8")


def compose_triptych(
    *,
    job_id: str,
    dpi: int = 300,
    preview_only: bool = False,
    panel_label: str = "A",
) -> dict[str, Any]:
    """Compose classic SCI publication triptych matching reference layout:
    Clean white canvas | Bold top-left letter | Black dashed zoom box & solid connectors | Black dashed center frame | DS ball-and-stick 2D | Minimal caption.
    """
    job_dir, state = load_job_state(job_id)
    render = state.get("render")
    docking = state.get("docking")
    ir = state.get("interactions")
    if not render or not docking or not ir:
        raise RuntimeError("Render 3D and 2D panels before composing triptych.")

    r3 = render["render_3d"]
    r2 = render["render_2d"]

    panel_size = 1000
    pad_x = 48
    pad_top = 72
    gap_left = 110  # Generous gap between left global view and zoomed pocket for clean diagonal connector lines
    gap_right = 28
    footer_h = 92

    canvas_w = pad_x * 2 + panel_size * 3 + gap_left + gap_right
    canvas_h = pad_top + panel_size + footer_h

    px1 = pad_x
    px2 = pad_x + panel_size + gap_left
    px3 = px2 + panel_size + gap_right
    py = pad_top

    global_b64 = base64.b64encode(Path(r3["global_png_path"]).read_bytes()).decode("ascii")
    local_defs, local_svg_inner = _extract_svg_defs_and_body(Path(r3["local_svg_path"]).read_text(encoding="utf-8"))
    d2_defs, d2_svg_inner = _extract_svg_defs_and_body(Path(r2["svg_path"]).read_text(encoding="utf-8"))

    # Merge any <defs> into top-level SVG so CairoSVG resolves all radialGradients & filters cleanly
    combined_defs = ""
    if local_defs or d2_defs:
        inner_defs = "\n".join(
            re.sub(r"</?defs>", "", d).strip() for d in (local_defs, d2_defs) if d
        )
        combined_defs = f"  <defs>\n{inner_defs}\n  </defs>"

    gx1, gy1, gx2, gy2 = r3["global_zoom_box"]
    abs_gx1, abs_gy1 = px1 + gx1, py + gy1
    abs_gx2, abs_gy2 = px1 + gx2, py + gy2

    lig_name = state["ligand"]["name"]
    target_name = state["receptor"]["target_name"]
    pdb_id = state["receptor"].get("pdb_id") or "Local"
    affinity = docking.get("best_affinity_kcal_mol")
    footer_left = f"{lig_name} - {target_name}  (PDB: {pdb_id})"
    footer_right = f"BE: {affinity:.4f} kcal/mol" if affinity is not None else ""
    footer_text = f"{footer_left}      {footer_right}".strip()

    svg_parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{canvas_w}" height="{canvas_h}" viewBox="0 0 {canvas_w} {canvas_h}">',
        combined_defs,
        f'  <rect x="0" y="0" width="{canvas_w}" height="{canvas_h}" fill="#FFFFFF" />',
        # Bold top-left figure letter (matches reference A / B / C)
        f'  <text x="{pad_x}" y="58" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" '
        f'font-size="52" font-weight="700" fill="#111827">{html.escape(panel_label)}</text>',
        # Panel 1: Global 3D overview + crisp black dashed zoom box (no outer box border!)
        '  <g id="panel-global">',
        f'    <image href="data:image/png;base64,{global_b64}" x="{px1}" y="{py}" width="{panel_size}" height="{panel_size}" />',
        f'    <rect x="{abs_gx1:.1f}" y="{abs_gy1:.1f}" width="{abs_gx2 - abs_gx1:.1f}" height="{abs_gy2 - abs_gy1:.1f}" '
        f'fill="none" stroke="#111827" stroke-width="5.5" stroke-dasharray="20,14" />',
        '  </g>',
        # Solid black diagonal connector lines from global zoom box -> local pocket frame
        '  <g id="zoom-connectors">',
        f'    <line x1="{abs_gx2:.1f}" y1="{abs_gy1:.1f}" x2="{px2}" y2="{py}" stroke="#111827" stroke-width="4.0" />',
        f'    <line x1="{abs_gx2:.1f}" y1="{abs_gy2:.1f}" x2="{px2}" y2="{py + panel_size}" stroke="#111827" stroke-width="4.0" />',
        '  </g>',
        # Panel 2: Local 3D pocket inside matching black dashed border
        f'  <g id="panel-local" transform="translate({px2},{py})">',
        f'    {local_svg_inner}',
        f'    <rect x="0" y="0" width="{panel_size}" height="{panel_size}" fill="none" stroke="#111827" stroke-width="5.5" stroke-dasharray="22,14" />',
        '  </g>',
        # Panel 3: Pure-vector Discovery Studio 3D-shaded ball-and-stick 2D diagram (borderless white)
        f'  <g id="panel-2d" transform="translate({px3},{py})">',
        f'    {d2_svg_inner}',
        '  </g>',
        # Minimal SCI bottom caption centered under the triptych
        f'  <text x="{canvas_w * 0.36:.1f}" y="{py + panel_size + 56}" text-anchor="middle" '
        f'font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="34" font-weight="500" fill="#111827">'
        f'{html.escape(footer_left)}</text>',
        f'  <text x="{canvas_w * 0.67:.1f}" y="{py + panel_size + 56}" text-anchor="middle" '
        f'font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="34" font-weight="500" fill="#111827">'
        f'{html.escape(footer_right)}</text>',
        "</svg>",
    ]

    triptych_svg = job_dir / "triptych.svg"
    triptych_svg.write_text("\n".join(p for p in svg_parts if p), encoding="utf-8")

    preview_png = job_dir / "triptych_preview.png"
    cairosvg.svg2png(url=str(triptych_svg), write_to=str(preview_png), output_width=1300)

    result: dict[str, Any] = {
        "triptych_svg_path": str(triptych_svg),
        "triptych_preview_png_path": str(preview_png),
        "footer_text": footer_text,
    }

    if not preview_only:
        scale = max(1.0, float(dpi) / 300.0)
        out_w = int(round(canvas_w * scale))
        final_png = job_dir / f"triptych_{dpi}dpi.png"
        final_pdf = job_dir / "triptych.pdf"
        molstar_html = job_dir / "preview_3d_molstar.html"

        cairosvg.svg2png(url=str(triptych_svg), write_to=str(final_png), output_width=out_w)
        cairosvg.svg2pdf(url=str(triptych_svg), write_to=str(final_pdf))
        _write_molstar_html(
            Path(docking["complex_pdb_path"]),
            title=f"{lig_name} - {target_name}",
            subtitle=footer_text,
            out_html=molstar_html,
        )
        result.update(
            {
                "triptych_png_path": str(final_png),
                "triptych_pdf_path": str(final_pdf),
                "pse_path": r3["pse_path"],
                "interactive_2d_html_path": r2["interactive_html_path"],
                "interactive_3d_molstar_html_path": str(molstar_html),
                "dpi": dpi,
            }
        )
        state["stage"] = "exported"
        state["deliverables"] = result
        save_job_state(job_dir, state)

    return result
