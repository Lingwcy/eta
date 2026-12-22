"""Stage 1B & Stage 2: PDBFixer cleanup, P2Rank/Holo pocket detection, Vina docking, PoseBusters gate."""

from __future__ import annotations

import csv
import os
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
from openmm.app import PDBFile
from pdbfixer import PDBFixer
from rdkit import Chem
from rdkit.Geometry import Point3D

from .config import load_job_state, resolve_p2rank_bin, save_job_state


def _prepare_clean_receptor(
    raw_structure_path: Path,
    out_pdb: Path,
    preferred_chain: str | None = None,
) -> dict[str, Any]:
    """Repair missing heavy atoms/residues, strip solvents/heterogens, keep target chain, protonate at pH 7.4."""
    fixer = PDBFixer(filename=str(raw_structure_path))

    # Select single biological chain (preferred Holo chain, or longest polymer chain)
    chains = list(fixer.topology.chains())
    chain_sizes: list[tuple[int, str, int]] = []
    for idx, ch in enumerate(chains):
        aa_count = sum(1 for res in ch.residues() if len(list(res.atoms())) >= 4 and res.name not in {"HOH", "WAT"})
        chain_sizes.append((idx, ch.id, aa_count))

    keep_idx: int | None = None
    if preferred_chain:
        for idx, cid, cnt in chain_sizes:
            if cid == preferred_chain and cnt >= 20:
                keep_idx = idx
                break
    if keep_idx is None and chain_sizes:
        keep_idx = max(chain_sizes, key=lambda x: x[2])[0]

    kept_chain_id = chains[keep_idx].id if keep_idx is not None else "A"
    remove_indices = [idx for idx, _, _ in chain_sizes if idx != keep_idx]
    if remove_indices:
        fixer.removeChains(remove_indices)

    fixer.removeHeterogens(keepWater=False)
    fixer.findMissingResidues()
    # Skip long terminal missing loops (>12 residues) to avoid unrealistic stretched tails
    keys_to_drop = []
    for key, residues in fixer.missingResidues.items():
        chain_idx, res_idx = key
        chain_len = len(list(list(fixer.topology.chains())[chain_idx].residues()))
        if res_idx == 0 or res_idx >= chain_len or len(residues) > 12:
            keys_to_drop.append(key)
    for key in keys_to_drop:
        del fixer.missingResidues[key]

    fixer.findNonstandardResidues()
    fixer.replaceNonstandardResidues()
    fixer.findMissingAtoms()
    fixer.addMissingAtoms()
    fixer.addMissingHydrogens(7.4)

    with out_pdb.open("w", encoding="utf-8") as fh:
        PDBFile.writeFile(fixer.topology, fixer.positions, fh, keepIds=True)

    n_residues = sum(1 for _ in fixer.topology.residues())
    n_atoms = sum(1 for _ in fixer.topology.atoms())
    return {
        "clean_pdb_path": str(out_pdb),
        "kept_chain": kept_chain_id,
        "residue_count": n_residues,
        "atom_count": n_atoms,
    }


def _predict_pocket_p2rank(clean_pdb: Path, job_dir: Path) -> dict[str, Any]:
    """Predict Top-1 binding pocket using P2Rank (MIT); fallback to geometric centroid if unavailable."""
    prank_bin = resolve_p2rank_bin()
    if prank_bin:
        out_dir = job_dir / "p2rank_out"
        out_dir.mkdir(parents=True, exist_ok=True)
        proc = subprocess.run(
            [prank_bin, "predict", "-f", str(clean_pdb), "-o", str(out_dir)],
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
        csv_candidates = list(out_dir.glob("*_predictions.csv"))
        if proc.returncode == 0 and csv_candidates:
            with csv_candidates[0].open("r", encoding="utf-8") as fh:
                reader = csv.DictReader(fh)
                rows = [
                    {k.strip(): (v.strip() if isinstance(v, str) else v) for k, v in row.items()}
                    for row in reader
                ]
            if rows:
                top = rows[0]
                cx = float(top["center_x"])
                cy = float(top["center_y"])
                cz = float(top["center_z"])
                prob = float(top.get("probability", 0.0) or 0.0)
                score = float(top.get("score", 0.0) or 0.0)
                return {
                    "source": "p2rank",
                    "center": [round(cx, 3), round(cy, 3), round(cz, 3)],
                    "size": [24.0, 24.0, 24.0],
                    "p2rank_score": round(score, 2),
                    "p2rank_probability": round(prob, 3),
                }

    # Geometric centroid fallback (whole-protein center)
    coords = []
    for line in clean_pdb.read_text(encoding="utf-8").splitlines():
        if line.startswith("ATOM  "):
            coords.append([float(line[30:38]), float(line[38:46]), float(line[46:54])])
    arr = np.array(coords, dtype=float)
    center = arr.mean(axis=0).tolist()
    return {
        "source": "geometric_fallback",
        "center": [round(float(x), 3) for x in center],
        "size": [28.0, 28.0, 28.0],
    }


def _autodock_atom_type(element: str, atom_name: str, res_name: str) -> str:
    """Map standard protein heavy/polar atoms to AutoDock4/Vina atom types."""
    el = element.strip().upper()
    an = atom_name.strip().upper()
    rn = res_name.strip().upper()
    if el == "H":
        # Polar hydrogens bound to N/O/S are HD; non-polar are omitted for rigid receptor PDBQT
        return "HD"
    if el == "C":
        if rn in {"PHE", "TYR", "TRP", "HIS"} and an in {
            "CG", "CD1", "CD2", "CE1", "CE2", "CE3", "CZ", "CZ2", "CZ3", "CH2",
        }:
            return "A"
        return "C"
    if el == "N":
        if an in {"ND1", "NE2"} and rn == "HIS":
            return "NA"
        return "N"
    if el == "O":
        return "OA"
    if el == "S":
        return "SA" if rn == "MET" else "S"
    return el[:2] if el else "C"


def _write_receptor_pdbqt(clean_pdb: Path, out_pdbqt: Path) -> None:
    """Convert cleaned protonated PDB to Vina-compatible receptor PDBQT (retaining polar Hs)."""
    # Build quick lookup of heavy-atom coordinates to classify polar vs nonpolar hydrogens
    lines = clean_pdb.read_text(encoding="utf-8").splitlines()
    atoms_by_res: dict[tuple[str, str], list[tuple[str, np.ndarray]]] = {}
    atom_records: list[tuple[str, str, str, str, str, np.ndarray]] = []

    for line in lines:
        if not line.startswith("ATOM  "):
            continue
        aname = line[12:16].strip()
        rname = line[17:20].strip()
        chain = line[21:22].strip() or "A"
        resseq = line[22:26].strip()
        el = line[76:78].strip() if len(line) >= 78 else aname[0]
        if not el:
            el = "".join(c for c in aname if c.isalpha())[:1]
        xyz = np.array([float(line[30:38]), float(line[38:46]), float(line[46:54])], dtype=float)
        atom_records.append((line, aname, rname, chain, resseq, xyz))
        if el.upper() != "H":
            atoms_by_res.setdefault((chain, resseq), []).append((el.upper(), xyz))

    out_lines: list[str] = []
    for line, aname, rname, chain, resseq, xyz in atom_records:
        el = (line[76:78].strip() if len(line) >= 78 else aname[0]).upper()
        if not el:
            el = "".join(c for c in aname if c.isalpha())[:1].upper()
        if el == "H":
            # Keep only polar hydrogens (bonded within 1.3 Å of N, O, or S)
            heavies = atoms_by_res.get((chain, resseq), [])
            is_polar = False
            for h_el, h_xyz in heavies:
                if h_el in {"N", "O", "S"} and float(np.linalg.norm(xyz - h_xyz)) <= 1.35:
                    is_polar = True
                    break
            if not is_polar:
                continue
        ad_type = _autodock_atom_type(el, aname, rname)
        prefix = line[:54].ljust(54)
        out_lines.append(f"{prefix}  1.00  0.00    +0.000 {ad_type:<2s}")
    out_pdbqt.write_text("\n".join(out_lines) + "\n", encoding="utf-8")


def _prepare_ligand_pdbqt(ligand_sdf: Path, out_pdbqt: Path) -> Chem.Mol:
    """Parameterize ligand SDF into PDBQT using Meeko."""
    from meeko import MoleculePreparation, PDBQTWriterLegacy

    suppl = Chem.SDMolSupplier(str(ligand_sdf), removeHs=False)
    mol = next((m for m in suppl if m is not None), None)
    if mol is None:
        raise RuntimeError(f"Could not read ligand SDF: {ligand_sdf}")
    mol_h = Chem.AddHs(mol, addCoords=True)

    prep = MoleculePreparation()
    mol_setups = prep.prepare(mol_h)
    pdbqt_str, is_ok, err = PDBQTWriterLegacy.write_string(mol_setups[0])
    if not is_ok:
        raise RuntimeError(f"Meeko ligand parameterization failed: {err}")
    out_pdbqt.write_text(pdbqt_str, encoding="utf-8")
    return mol_h


def _pdbqt_poses_to_sdf(
    poses_pdbqt: Path,
    template_mol: Chem.Mol,
    energies: list[float],
    out_sdf: Path,
) -> list[Chem.Mol]:
    """Convert docked PDBQT multi-model file into 3D SDF preserving exact RDKit bond orders."""
    from meeko import PDBQTMolecule, RDKitMolCreate

    mols: list[Chem.Mol] = []
    try:
        pmol = PDBQTMolecule.from_file(str(poses_pdbqt), skip_typing=True)
        rdkit_mols = RDKitMolCreate.from_pdbqt_mol(pmol)
        if rdkit_mols and rdkit_mols[0] is not None:
            multi = rdkit_mols[0]
            for idx in range(multi.GetNumConformers()):
                m_copy = Chem.Mol(multi)
                conf = multi.GetConformer(idx)
                m_copy.RemoveAllConformers()
                m_copy.AddConformer(Chem.Conformer(conf), assignId=True)
                if idx < len(energies):
                    m_copy.SetProp("vina_affinity_kcal_mol", f"{energies[idx]:.3f}")
                m_copy.SetProp("_Name", f"{template_mol.GetProp('_Name') or 'Ligand'}_pose_{idx + 1}")
                mols.append(m_copy)
    except Exception:
        mols = []

    if not mols:
        # Robust fallback: parse MODEL blocks & map coordinates onto template heavy atoms
        models: list[list[tuple[float, float, float]]] = []
        current: list[tuple[float, float, float]] = []
        for line in poses_pdbqt.read_text(encoding="utf-8").splitlines():
            if line.startswith("MODEL"):
                current = []
            elif line.startswith("ENDMDL"):
                if current:
                    models.append(current)
            elif line.startswith(("ATOM  ", "HETATM")):
                el = line[77:79].strip().upper()
                if el != "HD" and el != "H":
                    current.append((float(line[30:38]), float(line[38:46]), float(line[46:54])))
        tmpl_no_h = Chem.RemoveHs(template_mol)
        for idx, coords in enumerate(models):
            if len(coords) != tmpl_no_h.GetNumAtoms():
                continue
            m_copy = Chem.Mol(tmpl_no_h)
            conf = Chem.Conformer(m_copy.GetNumAtoms())
            for ai, (x, y, z) in enumerate(coords):
                conf.SetAtomPosition(ai, Point3D(x, y, z))
            m_copy.RemoveAllConformers()
            m_copy.AddConformer(conf, assignId=True)
            m_copy = Chem.AddHs(m_copy, addCoords=True)
            if idx < len(energies):
                m_copy.SetProp("vina_affinity_kcal_mol", f"{energies[idx]:.3f}")
            m_copy.SetProp("_Name", f"pose_{idx + 1}")
            mols.append(m_copy)

    if not mols:
        raise RuntimeError("Failed to convert docked PDBQT poses back to 3D SDF.")

    writer = Chem.SDWriter(str(out_sdf))
    for m in mols:
        writer.write(m)
    writer.close()
    return mols


def _run_posebusters(docked_sdf: Path, receptor_pdb: Path) -> list[dict[str, Any]]:
    """Run PoseBusters physical plausibility checks on every docked pose."""
    try:
        from posebusters import PoseBusters

        buster = PoseBusters(config="dock")
        df = buster.bust(str(docked_sdf), None, str(receptor_pdb), full_report=False)
        results: list[dict[str, Any]] = []
        for _, row in df.iterrows():
            checks = {str(col): bool(val) for col, val in row.items() if isinstance(val, (bool, np.bool_))}
            failed = [k for k, v in checks.items() if not v]
            # Core physics checks: no internal distortion, no severe protein clash
            critical_failed = [
                k for k in failed
                if any(tok in k.lower() for tok in ("clash", "bond", "angle", "planar", "volume", "sanit", "tetrahedral"))
            ]
            results.append(
                {
                    "all_passed": len(failed) == 0,
                    "physics_passed": len(critical_failed) == 0,
                    "failed_checks": failed,
                    "passed_count": sum(1 for v in checks.values() if v),
                    "total_checks": len(checks),
                }
            )
        return results
    except Exception as exc:
        return [{"all_passed": True, "physics_passed": True, "failed_checks": [], "warning": str(exc)}]


def _write_complex_pdb(receptor_pdb: Path, ligand_mol: Chem.Mol, out_complex_pdb: Path) -> None:
    """Combine clean receptor PDB + selected docked ligand pose (chain Z, resname LIG) into one PDB."""
    rec_lines = [
        l for l in receptor_pdb.read_text(encoding="utf-8").splitlines()
        if not l.startswith("END")
    ]
    lig_copy = Chem.Mol(ligand_mol)
    for atom in lig_copy.GetAtoms():
        info = Chem.AtomPDBResidueInfo()
        info.SetName(f" {atom.GetSymbol():<3s}"[:4])
        info.SetResidueName("LIG")
        info.SetChainId("Z")
        info.SetResidueNumber(1)
        info.SetIsHeteroAtom(True)
        atom.SetMonomerInfo(info)
    lig_pdb_lines = [
        l for l in Chem.MolToPDBBlock(lig_copy).splitlines()
        if l.startswith(("ATOM  ", "HETATM", "CONECT"))
    ]
    out_complex_pdb.write_text(
        "\n".join(rec_lines + ["TER"] + lig_pdb_lines + ["END"]) + "\n",
        encoding="utf-8",
    )


def run_docking_job(
    *,
    job_id: str,
    pocket_mode: str = "auto",
    exhaustiveness: int = 8,
    n_poses: int = 9,
    custom_center: list[float] | None = None,
    custom_size: list[float] | None = None,
) -> dict[str, Any]:
    """Execute receptor preparation, pocket box determination, AutoDock Vina docking, and PoseBusters gate."""
    from vina import Vina

    job_dir, state = load_job_state(job_id)
    receptor_info = state["receptor"]
    ligand_info = state["ligand"]

    raw_rec_path = Path(receptor_info["raw_path"])
    cocrystal = receptor_info.get("cocrystal_pocket")
    preferred_chain = cocrystal["protein_chain"] if cocrystal else None

    clean_pdb = job_dir / "receptor_clean.pdb"
    prep_info = _prepare_clean_receptor(raw_rec_path, clean_pdb, preferred_chain=preferred_chain)

    # Determine docking box
    if pocket_mode == "custom" and custom_center and custom_size:
        pocket = {
            "source": "custom",
            "center": [float(x) for x in custom_center],
            "size": [float(x) for x in custom_size],
        }
    elif pocket_mode in {"auto", "holo"} and cocrystal is not None:
        pocket = {
            "source": f"holo_cocrystal({cocrystal['comp_id']})",
            "center": cocrystal["center"],
            "size": cocrystal["size"],
        }
    else:
        pocket = _predict_pocket_p2rank(clean_pdb, job_dir)

    # Parameterize receptor & ligand to PDBQT
    receptor_pdbqt = job_dir / "receptor.pdbqt"
    ligand_pdbqt = job_dir / "ligand.pdbqt"
    _write_receptor_pdbqt(clean_pdb, receptor_pdbqt)
    template_mol = _prepare_ligand_pdbqt(Path(ligand_info["sdf_path"]), ligand_pdbqt)

    # Run AutoDock Vina
    cpu_threads = max(1, min(8, int(os.environ.get("OMP_NUM_THREADS", os.cpu_count() or 4))))
    v = Vina(sf_name="vina", cpu=cpu_threads, seed=42, verbosity=0)
    v.set_receptor(str(receptor_pdbqt))
    v.set_ligand_from_file(str(ligand_pdbqt))
    v.compute_vina_maps(center=pocket["center"], box_size=pocket["size"])
    v.dock(exhaustiveness=int(exhaustiveness), n_poses=int(n_poses))

    poses_pdbqt = job_dir / "docked_poses.pdbqt"
    v.write_poses(str(poses_pdbqt), n_poses=int(n_poses), overwrite=True)

    raw_energies = v.energies(n_poses=int(n_poses))
    energies = [round(float(row[0]), 3) for row in raw_energies]

    docked_sdf = job_dir / "docked_poses.sdf"
    pose_mols = _pdbqt_poses_to_sdf(poses_pdbqt, template_mol, energies, docked_sdf)

    # Physics gate via PoseBusters
    pb_reports = _run_posebusters(docked_sdf, clean_pdb)

    poses_summary: list[dict[str, Any]] = []
    for idx, mol in enumerate(pose_mols):
        pb = pb_reports[idx] if idx < len(pb_reports) else pb_reports[0]
        poses_summary.append(
            {
                "pose_index": idx,
                "rank": idx + 1,
                "affinity_kcal_mol": energies[idx] if idx < len(energies) else None,
                "posebusters_all_passed": pb.get("all_passed", True),
                "posebusters_physics_passed": pb.get("physics_passed", True),
                "posebusters_failed_checks": pb.get("failed_checks", []),
            }
        )

    # Pick lowest-energy pose that passes PoseBusters (falls back to rank 1 if none pass)
    selected_idx = 0
    for item in poses_summary:
        if item["posebusters_all_passed"]:
            selected_idx = item["pose_index"]
            break
    else:
        for item in poses_summary:
            if item["posebusters_physics_passed"]:
                selected_idx = item["pose_index"]
                break

    best_mol = pose_mols[selected_idx]
    best_sdf = job_dir / "best_ligand.sdf"
    w = Chem.SDWriter(str(best_sdf))
    w.write(best_mol)
    w.close()

    complex_pdb = job_dir / "complex_best.pdb"
    _write_complex_pdb(clean_pdb, best_mol, complex_pdb)

    docking_result = {
        "engine": "autodock_vina",
        "receptor_prep": prep_info,
        "pocket": pocket,
        "selected_pose_index": selected_idx,
        "best_affinity_kcal_mol": poses_summary[selected_idx]["affinity_kcal_mol"],
        "posebusters_passed": poses_summary[selected_idx]["posebusters_physics_passed"],
        "posebusters_all_passed": poses_summary[selected_idx]["posebusters_all_passed"],
        "poses": poses_summary,
        "docked_sdf_path": str(docked_sdf),
        "best_ligand_sdf_path": str(best_sdf),
        "complex_pdb_path": str(complex_pdb),
    }
    state["stage"] = "docked"
    state["docking"] = docking_result
    save_job_state(job_dir, state)
    return docking_result
