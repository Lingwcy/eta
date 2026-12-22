"""High-level orchestration, deterministic Pre-QA, and restricted discrete action space for VLM QA."""

from __future__ import annotations

import copy
from typing import Any

from .compose import compose_triptych
from .config import load_job_state, save_job_state
from .docking import run_docking_job
from .interactions import run_interactions_job
from .render_2d import render_2d_diagram
from .render_3d import render_3d_views
from .resolver import run_resolve_job

MAX_ADJUST_ROUNDS = 3
ALLOWED_STYLES = {
    "sci_blue",
    "sci_pink",
    "sci_mint",
    "nature_pastel",
    "science_clean",
    "cell_vibrant",
}


def _compute_pre_qa_score(r3_qa: dict[str, Any], r2_qa: dict[str, Any]) -> tuple[float, list[str]]:
    issues: list[str] = []
    vis = float(r3_qa.get("ligand_visible_ratio", 1.0))
    l_ov = int(r3_qa.get("label_overlap_count", 0))
    c_ov = int(r2_qa.get("circle_overlap_count", 0))

    if vis < 0.65:
        issues.append(f"Low ligand visibility ({vis:.2f}); consider rotate_camera or hide_foreground.")
    if l_ov > 0:
        issues.append(f"{l_ov} overlapping 3D residue label(s) detected.")
    if c_ov > 0:
        issues.append(f"{c_ov} overlapping 2D residue circle(s) detected; consider prune_2d_vdw.")

    score = vis * 100.0 - l_ov * 20.0 - c_ov * 20.0
    return round(score, 2), issues


def run_render_preview(
    *,
    job_id: str,
    style_preset: str | None = None,
    ray_trace: bool = False,
) -> dict[str, Any]:
    """Render fast preview 3D + 2D + triptych and run deterministic Pre-QA."""
    job_dir, state = load_job_state(job_id)
    if style_preset:
        if style_preset not in ALLOWED_STYLES:
            raise ValueError(f"Unsupported style_preset '{style_preset}'. Allowed: {sorted(ALLOWED_STYLES)}")
        state["scene"]["style_preset"] = style_preset
        save_job_state(job_dir, state)

    r3 = render_3d_views(job_id=job_id, width=1000, height=1000, ray_trace=ray_trace, dpi=150)
    r2 = render_2d_diagram(job_id=job_id, width=1000, height=1000)

    job_dir, state = load_job_state(job_id)
    state["render"] = {"render_3d": r3, "render_2d": r2}
    save_job_state(job_dir, state)

    comp = compose_triptych(job_id=job_id, dpi=150, preview_only=True)
    score, issues = _compute_pre_qa_score(r3["pre_qa"], r2["pre_qa"])

    job_dir, state = load_job_state(job_id)
    scene = state["scene"]
    snapshot = {
        "iteration": scene["iteration"],
        "score": score,
        "params": {
            "rot_x": scene["rot_x"],
            "rot_y": scene["rot_y"],
            "rot_z": scene["rot_z"],
            "zoom_factor": scene["zoom_factor"],
            "foreground_slab": scene["foreground_slab"],
            "style_preset": scene["style_preset"],
            "max_2d_vdw": scene["max_2d_vdw"],
            "hidden_residues": list(scene["hidden_residues"]),
        },
    }
    scene["history"].append(snapshot)
    if score >= scene.get("best_score", -1e9):
        scene["best_score"] = score
        scene["best_params"] = copy.deepcopy(snapshot["params"])
    state["stage"] = "rendered_preview"
    save_job_state(job_dir, state)

    return {
        "job_id": job_id,
        "iteration": scene["iteration"],
        "remaining_adjustments": max(0, MAX_ADJUST_ROUNDS - scene["iteration"]),
        "pre_qa": {
            "passed": len(issues) == 0,
            "score": score,
            "issues": issues,
            "ligand_visible_ratio": r3["pre_qa"]["ligand_visible_ratio"],
            "label_overlap_count": r3["pre_qa"]["label_overlap_count"],
            "circle_overlap_count": r2["pre_qa"]["circle_overlap_count"],
        },
        "preview_image_path": comp["triptych_preview_png_path"],
        "panel_local_3d_path": r3["local_png_path"],
        "panel_2d_path": r2["png_path"],
        "scene": snapshot["params"],
    }


def run_adjust_scene(
    *,
    job_id: str,
    action: str,
    axis: str | None = None,
    deg: float | None = None,
    zoom_factor: float | None = None,
    slab_angstrom: float | None = None,
    max_vdw_count: int | None = None,
    style_preset: str | None = None,
    hide_residue: str | None = None,
    show_residue: str | None = None,
) -> dict[str, Any]:
    """Apply ONE whitelisted discrete visual adjustment (capped at 3 rounds + rollback_best)."""
    job_dir, state = load_job_state(job_id)
    scene = state["scene"]

    if action == "rollback_best":
        best_params = scene.get("best_params")
        if not best_params:
            raise RuntimeError("No previous best frame recorded to roll back to.")
        scene.update(copy.deepcopy(best_params))
        save_job_state(job_dir, state)
        return run_render_preview(job_id=job_id, ray_trace=False)

    if scene["iteration"] >= MAX_ADJUST_ROUNDS:
        return {
            "job_id": job_id,
            "capped": True,
            "message": (
                f"Reached maximum visual adjustment limit ({MAX_ADJUST_ROUNDS} rounds) to prevent VLM drift. "
                "Call action='rollback_best' or proceed directly to mol_export_deliverables (the exported .pse and interactive_2d.html also allow instant manual fine-tuning)."
            ),
            "scene": {k: scene[k] for k in ("rot_x", "rot_y", "rot_z", "zoom_factor", "foreground_slab", "style_preset", "max_2d_vdw")},
        }

    if action == "rotate_camera":
        ax = (axis or "y").lower()
        if ax not in {"x", "y", "z"}:
            raise ValueError("axis must be 'x', 'y', or 'z'")
        delta = float(deg if deg is not None else 30.0)
        delta = max(-180.0, min(180.0, delta))
        scene[f"rot_{ax}"] = (float(scene[f"rot_{ax}"]) + delta) % 360.0
    elif action == "zoom_adjust":
        factor = float(zoom_factor if zoom_factor is not None else 1.15)
        scene["zoom_factor"] = round(max(0.6, min(1.8, float(scene["zoom_factor"]) * factor)), 3)
    elif action == "hide_foreground":
        slab = float(slab_angstrom if slab_angstrom is not None else 6.0)
        scene["foreground_slab"] = round(max(2.0, min(14.0, slab)), 2)
    elif action == "prune_2d_vdw":
        cnt = int(max_vdw_count if max_vdw_count is not None else 6)
        scene["max_2d_vdw"] = max(0, min(16, cnt))
    elif action == "switch_style":
        if style_preset not in ALLOWED_STYLES:
            raise ValueError(f"style_preset must be one of {sorted(ALLOWED_STYLES)}")
        scene["style_preset"] = style_preset
    elif action == "hide_residue":
        if not hide_residue:
            raise ValueError("hide_residue is required for action='hide_residue'")
        if hide_residue not in scene["hidden_residues"]:
            scene["hidden_residues"].append(hide_residue)
    elif action == "show_residue":
        if not show_residue:
            raise ValueError("show_residue is required for action='show_residue'")
        scene["hidden_residues"] = [r for r in scene["hidden_residues"] if r != show_residue]
    else:
        raise ValueError(
            f"Unknown action '{action}'. Allowed: rotate_camera, zoom_adjust, hide_foreground, "
            "prune_2d_vdw, switch_style, hide_residue, show_residue, rollback_best"
        )

    scene["iteration"] = int(scene["iteration"]) + 1
    save_job_state(job_dir, state)
    return run_render_preview(job_id=job_id, ray_trace=False)


def run_export_deliverables(*, job_id: str, dpi: int = 300) -> dict[str, Any]:
    """Final high-resolution raytraced 3D + vector 2D + publication triptych PNG/PDF/SVG + .pse + Mol* HTML."""
    r3 = render_3d_views(job_id=job_id, width=1000, height=1000, ray_trace=True, dpi=dpi)
    r2 = render_2d_diagram(job_id=job_id, width=1000, height=1000)

    job_dir, state = load_job_state(job_id)
    state["render"] = {"render_3d": r3, "render_2d": r2}
    save_job_state(job_dir, state)

    comp = compose_triptych(job_id=job_id, dpi=dpi, preview_only=False)
    score, issues = _compute_pre_qa_score(r3["pre_qa"], r2["pre_qa"])

    return {
        "job_id": job_id,
        "job_dir": str(job_dir),
        "pre_qa": {
            "passed": len(issues) == 0,
            "score": score,
            "issues": issues,
            "ligand_visible_ratio": r3["pre_qa"]["ligand_visible_ratio"],
            "label_overlap_count": r3["pre_qa"]["label_overlap_count"],
            "circle_overlap_count": r2["pre_qa"]["circle_overlap_count"],
        },
        "deliverables": comp,
    }


def run_full_pipeline(
    *,
    ligand_query: str,
    target_query: str,
    species: str = "Homo sapiens",
    preferred_pdb_id: str | None = None,
    pocket_mode: str = "auto",
    exhaustiveness: int = 8,
    style_preset: str = "sci_blue",
    dpi: int = 300,
    job_id: str | None = None,
) -> dict[str, Any]:
    """One-shot end-to-end convenience runner from names -> final SCI triptych deliverables."""
    res1 = run_resolve_job(
        ligand_query=ligand_query,
        target_query=target_query,
        species=species,
        preferred_pdb_id=preferred_pdb_id,
        job_id=job_id,
    )
    jid = res1["job_id"]
    res2 = run_docking_job(job_id=jid, pocket_mode=pocket_mode, exhaustiveness=exhaustiveness)
    res3 = run_interactions_job(job_id=jid)
    run_render_preview(job_id=jid, style_preset=style_preset, ray_trace=False)
    res5 = run_export_deliverables(job_id=jid, dpi=dpi)
    return {
        "job_id": jid,
        "ligand": res1["ligand"],
        "receptor": {
            "target_name": res1["receptor"]["target_name"],
            "pdb_id": res1["receptor"].get("pdb_id"),
            "resolution": res1["receptor"].get("resolution"),
            "source": res1["receptor"]["source"],
            "is_holo": res1["receptor"]["is_holo"],
        },
        "docking": {
            "best_affinity_kcal_mol": res2["best_affinity_kcal_mol"],
            "posebusters_passed": res2["posebusters_passed"],
            "pocket": res2["pocket"],
            "selected_pose_rank": res2["selected_pose_index"] + 1,
        },
        "interactions_summary": {
            "interaction_count": res3["interaction_count"],
            "hbond_count": res3["hbond_count"],
            "pi_count": res3["pi_count"],
            "hydrophobic_count": res3["hydrophobic_count"],
            "residue_count": res3["residue_count"],
        },
        "pre_qa": res5["pre_qa"],
        "deliverables": res5["deliverables"],
    }
