---
name: mol-docking
description: End-to-end AI molecular docking and SCI publication-grade 3D/2D triptych visualization workflow using Open-Source PyMOL, AutoDock Vina, PoseBusters, ProLIF, RDKit, and Mol*.
---

# Molecular Docking & SCI Triptych Workflow

Use the `mol_*` tools in this strict staged pipeline whenever the user asks to dock a small molecule into a protein target and generate publication-grade molecular docking figures.

## Pipeline Order

1. **`mol_resolve_structures`** — Pass the ligand (Chinese or English name, CID, SMILES, or file path) and protein target (gene symbol, PDB ID, UniProt ID, or file path).
   - If a rare Chinese herbal compound alias is not found directly, translate it to its standard English IUPAC/common name or SMILES and retry.
2. **`mol_run_docking`** — Runs PDBFixer receptor repair, Holo co-crystal box or P2Rank pocket prediction, Meeko parameterization, AutoDock Vina docking, and the **PoseBusters** physical plausibility gate.
   - Report the binding affinity (`kcal/mol`), PDB ID / AlphaFold ID, pocket source, and PoseBusters pass status.
3. **`mol_analyze_interactions`** — Extracts atomic and aromatic-ring interactions via ProLIF into the shared Interaction IR.
4. **`mol_render_preview`** — Generates the fast preview triptych (Left: Global 3D + projected red zoom box; Center: Local 3D pocket + external zero-overlap vector labels; Right: Discovery Studio style 2D SVG) and returns the preview image directly to you.
5. **Visual QA Checklist (Max 3 Rounds via `mol_adjust_scene`)** — Inspect the returned preview image carefully:
   - **Panel A (Global 3D)**: Is the red dashed zoom box cleanly framing the ligand without cutting off?
   - **Panel B (Local 3D)**: Is the ligand clearly visible (`ligand_visible_ratio >= 0.70`), unobstructed by foreground helices, and are all residue labels readable with 0 overlaps?
   - **Panel C (2D Diagram)**: Are all amino acid circles well-spaced, legible, and uncluttered?
   - If any check fails, issue **one** targeted `mol_adjust_scene` action (`rotate_camera`, `hide_foreground`, `zoom_adjust`, `prune_2d_vdw`, `switch_style`, or `hide_residue`). Never exceed 3 rounds; if a change worsens the image, call `action: "rollback_best"`.
6. **`mol_export_deliverables`** — Once visual QA passes, export the final ray-traced 300/500 DPI PNG, lossless PDF, editable SVG, PyMOL `.pse` session, standalone Mol* 3D HTML, and interactive drag-to-edit 2D HTML.

## Reporting Results

Always present:

- Target PDB / AlphaFold ID & resolution, ligand name & PubChem CID
- Best binding energy (`kcal/mol`) and PoseBusters status
- Key hydrogen bonds and $\pi$/hydrophobic residues with distances (Å)
- Clickable local paths for:
  - Final SCI Triptych (`triptych_300dpi.png`, `triptych.pdf`, `triptych.svg`)
  - Interactive 3D viewer (`preview_3d_molstar.html`) & draggable 2D editor (`interactive_2d.html`)
  - Editable PyMOL session (`complex_session.pse`)
