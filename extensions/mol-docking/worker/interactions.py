"""Stage 3: ProLIF atomic & aromatic-ring interaction fingerprint extraction (Interaction IR)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import MDAnalysis as mda
import numpy as np
import prolif as plf
from rdkit import Chem

from .config import load_job_state, save_job_state

# Discovery Studio visual category mapping & priority (higher = shown first / dominates residue circle color)
DS_INTERACTION_SPEC: dict[str, dict[str, Any]] = {
    "HBAcceptor": {
        "ds_category": "Conventional Hydrogen Bond",
        "color": "#2ECC71",
        "fill": "#D5F5E3",
        "stroke": "#1E8449",
        "dash": "5,3",
        "priority": 100,
    },
    "HBDonor": {
        "ds_category": "Conventional Hydrogen Bond",
        "color": "#2ECC71",
        "fill": "#D5F5E3",
        "stroke": "#1E8449",
        "dash": "5,3",
        "priority": 100,
    },
    "Anionic": {
        "ds_category": "Salt Bridge / Electrostatic",
        "color": "#F39C12",
        "fill": "#FDEBD0",
        "stroke": "#B9770E",
        "dash": "6,3",
        "priority": 90,
    },
    "Cationic": {
        "ds_category": "Salt Bridge / Electrostatic",
        "color": "#F39C12",
        "fill": "#FDEBD0",
        "stroke": "#B9770E",
        "dash": "6,3",
        "priority": 90,
    },
    "PiCation": {
        "ds_category": "Pi-Cation / Pi-Anion",
        "color": "#E67E22",
        "fill": "#FAE5D3",
        "stroke": "#AF601A",
        "dash": "5,3",
        "priority": 85,
    },
    "CationPi": {
        "ds_category": "Pi-Cation / Pi-Anion",
        "color": "#E67E22",
        "fill": "#FAE5D3",
        "stroke": "#AF601A",
        "dash": "5,3",
        "priority": 85,
    },
    "PiStacking": {
        "ds_category": "Pi-Pi Stacked",
        "color": "#D946EF",
        "fill": "#F5D0FE",
        "stroke": "#A21CAF",
        "dash": "5,3",
        "priority": 80,
    },
    "FaceToFace": {
        "ds_category": "Pi-Pi Stacked",
        "color": "#D946EF",
        "fill": "#F5D0FE",
        "stroke": "#A21CAF",
        "dash": "5,3",
        "priority": 80,
    },
    "EdgeToFace": {
        "ds_category": "Pi-Pi T-shaped",
        "color": "#EC4899",
        "fill": "#FCE7F3",
        "stroke": "#BE185D",
        "dash": "5,3",
        "priority": 78,
    },
    "XBAcceptor": {
        "ds_category": "Halogen Bond",
        "color": "#06B6D4",
        "fill": "#CFFAFE",
        "stroke": "#0E7490",
        "dash": "4,3",
        "priority": 75,
    },
    "XBDonor": {
        "ds_category": "Halogen Bond",
        "color": "#06B6D4",
        "fill": "#CFFAFE",
        "stroke": "#0E7490",
        "dash": "4,3",
        "priority": 75,
    },
    "MetalAcceptor": {
        "ds_category": "Metal Coordination",
        "color": "#64748B",
        "fill": "#E2E8F0",
        "stroke": "#334155",
        "dash": "3,2",
        "priority": 88,
    },
    "Hydrophobic": {
        "ds_category": "Alkyl / Pi-Alkyl",
        "color": "#EC709B",
        "fill": "#FADCE8",
        "stroke": "#B83B68",
        "dash": "4,3",
        "priority": 50,
    },
    "VdWContact": {
        "ds_category": "van der Waals",
        "color": "#82C98A",
        "fill": "#E2F7E1",
        "stroke": "#4B9E55",
        "dash": "",
        "priority": 20,
    },
}


def _parse_residue_id(res_obj: Any) -> tuple[str, int, str]:
    """Parse ProLIF ResidueId (e.g. MET769.A) into (resname, resnum, chain)."""
    name = getattr(res_obj, "name", None)
    number = getattr(res_obj, "number", None)
    chain = getattr(res_obj, "chain", None)
    if name is not None and number is not None:
        return str(name).upper(), int(number), str(chain or "A")
    text = str(res_obj)
    parts = text.split(".")
    chain_str = parts[1] if len(parts) > 1 else "A"
    head = parts[0]
    resname = "".join(c for c in head if c.isalpha()).upper() or "RES"
    digits = "".join(c for c in head if c.isdigit() or c == "-")
    resnum = int(digits) if digits else 0
    return resname, resnum, chain_str


def _extract_ring_info(lig_mol: Chem.Mol) -> list[set[int]]:
    ri = lig_mol.GetRingInfo()
    return [set(r) for r in ri.AtomRings()]


def _load_receptor_for_prolif(receptor_pdb: Path) -> plf.Molecule:
    """Build a chemically exact RDKit/ProLIF receptor from OpenMM's residue bond topology (zero distance guessing)."""
    from openmm.app import PDBFile as OpenMMPDBFile
    from openmm.app.topology import Aromatic, Double, Triple
    from openmm.unit import angstrom
    from rdkit.Geometry import Point3D

    pdb = OpenMMPDBFile(str(receptor_pdb))
    pos_ang = pdb.positions.value_in_unit(angstrom)

    rw = Chem.RWMol()
    atom_map: dict[int, int] = {}
    for atom in pdb.topology.atoms():
        sym = atom.element.symbol if atom.element else "C"
        ra = Chem.Atom(sym)
        info = Chem.AtomPDBResidueInfo()
        info.SetName(f" {atom.name:<3s}"[:4])
        info.SetResidueName(atom.residue.name)
        info.SetChainId(atom.residue.chain.id or "A")
        try:
            rnum = int(atom.residue.id)
        except ValueError:
            digits = "".join(c for c in str(atom.residue.id) if c.isdigit() or c == "-")
            rnum = int(digits) if digits else 0
        info.SetResidueNumber(rnum)
        info.SetIsHeteroAtom(False)
        ra.SetMonomerInfo(info)
        atom_map[atom.index] = rw.AddAtom(ra)

    for bond in pdb.topology.bonds():
        a1 = atom_map[bond.atom1.index]
        a2 = atom_map[bond.atom2.index]
        btype = getattr(bond, "type", None)
        order = getattr(bond, "order", None)
        if btype is Aromatic:
            rd_bt = Chem.BondType.AROMATIC
        elif btype is Double or order == 2:
            rd_bt = Chem.BondType.DOUBLE
        elif btype is Triple or order == 3:
            rd_bt = Chem.BondType.TRIPLE
        else:
            rd_bt = Chem.BondType.SINGLE
        rw.AddBond(a1, a2, rd_bt)

    conf = Chem.Conformer(rw.GetNumAtoms())
    for idx, p in enumerate(pos_ang):
        conf.SetAtomPosition(idx, Point3D(float(p.x), float(p.y), float(p.z)))
    rw.AddConformer(conf, assignId=True)
    mol = rw.GetMol()

    # Standard residue protonation/aromaticity perception (skip strict property check for charged termini/HIS)
    try:
        Chem.SanitizeMol(mol)
    except Exception:
        Chem.SanitizeMol(
            mol,
            sanitizeOps=Chem.SanitizeFlags.SANITIZE_ALL ^ Chem.SanitizeFlags.SANITIZE_PROPERTIES,
        )
    return plf.Molecule.from_rdkit(mol)


def run_interactions_job(*, job_id: str, max_vdw_residues: int = 8) -> dict[str, Any]:
    """Extract atomic & aromatic-ring interactions using ProLIF and persist canonical Interaction IR."""
    job_dir, state = load_job_state(job_id)
    docking = state.get("docking")
    if not docking:
        raise RuntimeError("No docking result found. Run mol_run_docking first.")

    receptor_pdb = Path(docking["receptor_prep"]["clean_pdb_path"])
    best_lig_sdf = Path(docking["best_ligand_sdf_path"])

    suppl = Chem.SDMolSupplier(str(best_lig_sdf), removeHs=False)
    lig_rdkit = next((m for m in suppl if m is not None), None)
    if lig_rdkit is None:
        raise RuntimeError(f"Could not read docked ligand SDF: {best_lig_sdf}")
    lig_conf = lig_rdkit.GetConformer()
    lig_rings = _extract_ring_info(lig_rdkit)

    if hasattr(plf, "exceptions") and hasattr(plf.exceptions, "FragmentedResidueError"):
        plf.exceptions.FragmentedResidueError.on_error = "warn"

    u = mda.Universe(str(receptor_pdb))
    protein_sel = u.select_atoms("protein")
    prot_mol = _load_receptor_for_prolif(receptor_pdb)
    lig_plf = plf.Molecule.from_rdkit(lig_rdkit)

    # Run ProLIF fingerprint with comprehensive non-covalent interactions
    requested = [
        "HBDonor",
        "HBAcceptor",
        "Hydrophobic",
        "PiStacking",
        "PiCation",
        "CationPi",
        "Anionic",
        "Cationic",
        "XBAcceptor",
        "XBDonor",
        "VdWContact",
    ]
    available = set(plf.Fingerprint.list_available())
    active_interactions = [i for i in requested if i in available]

    fp = plf.Fingerprint(active_interactions, count=True)
    fp.run_from_iterable([lig_plf], prot_mol, progress=False)

    prot_conf = prot_mol.GetConformer()
    interactions: list[dict[str, Any]] = []
    seen_pairs: set[tuple[str, str, tuple[int, ...]]] = set()

    ifp_frame = fp.ifp.get(0, {})
    for (_lig_res, prot_res), inter_map in ifp_frame.items():
        resname, resnum, chain = _parse_residue_id(prot_res)
        res_key = f"{resname}{resnum}"
        for itype, metadata_tuple in inter_map.items():
            spec = DS_INTERACTION_SPEC.get(itype)
            if not spec:
                continue
            for meta in metadata_tuple:
                indices = meta.get("parent_indices") or meta.get("indices") or {}
                lig_idx = tuple(int(i) for i in (indices.get("ligand") or ()))
                prot_idx = tuple(int(i) for i in (indices.get("protein") or ()))
                if not lig_idx or not prot_idx:
                    continue

                # Deduplicate identical (residue, ds_category, ligand_atoms)
                dedup_key = (f"{chain}:{res_key}", spec["ds_category"], tuple(sorted(lig_idx)))
                if dedup_key in seen_pairs:
                    continue
                seen_pairs.add(dedup_key)

                # Compute exact 3D anchor coordinates (centroid for aromatic rings / multi-atom groups)
                lig_pts = np.array(
                    [
                        [
                            lig_conf.GetAtomPosition(i).x,
                            lig_conf.GetAtomPosition(i).y,
                            lig_conf.GetAtomPosition(i).z,
                        ]
                        for i in lig_idx
                        if i < lig_rdkit.GetNumAtoms()
                    ],
                    dtype=float,
                )
                prot_pts = np.array(
                    [
                        [
                            prot_conf.GetAtomPosition(i).x,
                            prot_conf.GetAtomPosition(i).y,
                            prot_conf.GetAtomPosition(i).z,
                        ]
                        for i in prot_idx
                        if i < prot_mol.GetNumAtoms()
                    ],
                    dtype=float,
                )
                if len(lig_pts) == 0 or len(prot_pts) == 0:
                    continue

                lig_anchor = lig_pts.mean(axis=0)
                prot_anchor = prot_pts.mean(axis=0)
                dist = float(meta.get("distance") or np.linalg.norm(lig_anchor - prot_anchor))

                # Detect whether ligand anchor is a ring center (for accurate 2D pi-interaction anchoring)
                lig_idx_set = set(lig_idx)
                is_ring = itype in {"PiStacking", "FaceToFace", "EdgeToFace", "PiCation", "CationPi"} or (
                    len(lig_idx_set) >= 5 and any(lig_idx_set == r for r in lig_rings)
                )

                # If H-bond involves hydrogen atom index, map to its parent heavy atom for cleaner 2D depiction
                lig_heavy_indices: list[int] = []
                for idx in lig_idx:
                    if idx >= lig_rdkit.GetNumAtoms():
                        continue
                    atom = lig_rdkit.GetAtomWithIdx(idx)
                    if atom.GetAtomicNum() == 1 and atom.GetNeighbors():
                        lig_heavy_indices.append(atom.GetNeighbors()[0].GetIdx())
                    else:
                        lig_heavy_indices.append(idx)
                lig_heavy_indices = sorted(set(lig_heavy_indices))

                interactions.append(
                    {
                        "residue_id": res_key,
                        "resname": resname,
                        "resnum": resnum,
                        "chain": chain,
                        "interaction_type": itype,
                        "ds_category": spec["ds_category"],
                        "color": spec["color"],
                        "fill": spec["fill"],
                        "stroke": spec["stroke"],
                        "dash": spec["dash"],
                        "priority": spec["priority"],
                        "distance_angstrom": round(dist, 2),
                        "ligand_atom_indices": list(lig_idx),
                        "ligand_heavy_indices": lig_heavy_indices,
                        "is_ring_interaction": is_ring,
                        "ligand_anchor_3d": [round(float(x), 3) for x in lig_anchor],
                        "protein_anchor_3d": [round(float(x), 3) for x in prot_anchor],
                    }
                )

    # Sort interactions by (priority desc, distance asc)
    interactions.sort(key=lambda x: (-x["priority"], x["distance_angstrom"]))

    # Build residue-level summary (strongest interaction determines DS circle color)
    residues_map: dict[str, dict[str, Any]] = {}
    for item in interactions:
        key = f"{item['chain']}:{item['resname']}{item['resnum']}"
        if key not in residues_map:
            residues_map[key] = {
                "key": key,
                "residue_id": item["residue_id"],
                "resname": item["resname"],
                "resnum": item["resnum"],
                "chain": item["chain"],
                "primary_category": item["ds_category"],
                "primary_priority": item["priority"],
                "color": item["color"],
                "fill": item["fill"],
                "stroke": item["stroke"],
                "min_distance": item["distance_angstrom"],
                "anchor_3d": item["protein_anchor_3d"],
                "interactions": [item],
            }
        else:
            entry = residues_map[key]
            entry["interactions"].append(item)
            entry["min_distance"] = min(entry["min_distance"], item["distance_angstrom"])
            if item["priority"] > entry["primary_priority"]:
                entry["primary_category"] = item["ds_category"]
                entry["primary_priority"] = item["priority"]
                entry["color"] = item["color"]
                entry["fill"] = item["fill"]
                entry["stroke"] = item["stroke"]
                entry["anchor_3d"] = item["protein_anchor_3d"]

    # Also capture nearby van der Waals residues within 4.0 Å not yet listed, for authentic DS 2D diagrams
    lig_heavy_coords = np.array(
        [
            [lig_conf.GetAtomPosition(a.GetIdx()).x, lig_conf.GetAtomPosition(a.GetIdx()).y, lig_conf.GetAtomPosition(a.GetIdx()).z]
            for a in lig_rdkit.GetAtoms()
            if a.GetAtomicNum() > 1
        ],
        dtype=float,
    )
    vdw_spec = DS_INTERACTION_SPEC["VdWContact"]
    for res in protein_sel.residues:
        rname = str(res.resname).upper()
        rnum = int(res.resnum)
        rchain = str(res.atoms[0].segid or res.atoms[0].chainID or "A").strip() or "A"
        if len(rchain) > 1:
            rchain = str(getattr(res.atoms[0], "chainID", "") or rchain[0])
        key = f"{rchain}:{rname}{rnum}"
        if key in residues_map:
            continue
        res_heavy = res.atoms.select_atoms("not name H*")
        if len(res_heavy) == 0:
            continue
        diff = res_heavy.positions[:, None, :] - lig_heavy_coords[None, :, :]
        dists = np.linalg.norm(diff, axis=2)
        min_d = float(dists.min())
        if min_d <= 4.1:
            p_i, l_i = np.unravel_index(int(dists.argmin()), dists.shape)
            p_coord = res_heavy.positions[p_i]
            l_coord = lig_heavy_coords[l_i]
            # Find RDKit heavy atom index matching l_i
            heavy_atom_indices = [a.GetIdx() for a in lig_rdkit.GetAtoms() if a.GetAtomicNum() > 1]
            lig_atom_idx = heavy_atom_indices[int(l_i)]
            vdw_item = {
                "residue_id": f"{rname}{rnum}",
                "resname": rname,
                "resnum": rnum,
                "chain": rchain,
                "interaction_type": "VdWContact",
                "ds_category": vdw_spec["ds_category"],
                "color": vdw_spec["color"],
                "fill": vdw_spec["fill"],
                "stroke": vdw_spec["stroke"],
                "dash": "",
                "priority": vdw_spec["priority"],
                "distance_angstrom": round(min_d, 2),
                "ligand_atom_indices": [lig_atom_idx],
                "ligand_heavy_indices": [lig_atom_idx],
                "is_ring_interaction": False,
                "ligand_anchor_3d": [round(float(x), 3) for x in l_coord],
                "protein_anchor_3d": [round(float(x), 3) for x in p_coord],
            }
            residues_map[key] = {
                "key": key,
                "residue_id": f"{rname}{rnum}",
                "resname": rname,
                "resnum": rnum,
                "chain": rchain,
                "primary_category": vdw_spec["ds_category"],
                "primary_priority": vdw_spec["priority"],
                "color": vdw_spec["color"],
                "fill": vdw_spec["fill"],
                "stroke": vdw_spec["stroke"],
                "min_distance": round(min_d, 2),
                "anchor_3d": [round(float(x), 3) for x in p_coord],
                "interactions": [vdw_item],
            }

    all_residues = sorted(
        residues_map.values(),
        key=lambda r: (-r["primary_priority"], r["min_distance"]),
    )

    # Split strong directional interactions vs pure VdW for clean reporting
    non_vdw_interactions = [i for i in interactions if i["interaction_type"] != "VdWContact"]
    hbond_count = sum(1 for i in non_vdw_interactions if i["ds_category"] == "Conventional Hydrogen Bond")
    pi_count = sum(1 for i in non_vdw_interactions if "Pi-" in i["ds_category"])
    hydrophobic_count = sum(1 for i in non_vdw_interactions if i["ds_category"] == "Alkyl / Pi-Alkyl")

    ir_payload = {
        "interaction_count": len(non_vdw_interactions),
        "hbond_count": hbond_count,
        "pi_count": pi_count,
        "hydrophobic_count": hydrophobic_count,
        "residue_count": len(all_residues),
        "max_vdw_residues": max_vdw_residues,
        "interactions": non_vdw_interactions,
        "residues": all_residues,
    }
    state["stage"] = "analyzed"
    state["interactions"] = ir_payload
    state["scene"]["max_2d_vdw"] = max_vdw_residues
    save_job_state(job_dir, state)
    return ir_payload
