"""Stage 1A: Ligand & Receptor structure resolution, scoring, and buffer filtering."""

from __future__ import annotations

import math
import re
import shutil
import urllib.parse
from pathlib import Path
from typing import Any

import requests
from rdkit import Chem
from rdkit.Chem import AllChem, Descriptors, rdMolDescriptors

from .config import (
    CHINESE_LIGAND_ALIASES,
    EXCLUDED_COMP_IDS,
    get_job_dir,
    sanitize_job_id,
    save_job_state,
)

HTTP_TIMEOUT = 30
RCSB_SEARCH_URL = "https://search.rcsb.org/rcsbsearch/v2/query"
RCSB_GRAPHQL_URL = "https://data.rcsb.org/graphql"
PUBCHEM_BASE = "https://pubchem.ncbi.nlm.nih.gov/rest/pug"
UNIPROT_SEARCH_URL = "https://rest.uniprot.org/uniprotkb/search"
ALPHAFOLD_API_URL = "https://alphafold.ebi.ac.uk/api/prediction"


def _looks_like_smiles(text: str) -> bool:
    if text.lower().startswith("smiles:"):
        return True
    if " " in text or len(text) < 3 or not text.isascii():
        return False
    # Reject simple alphanumeric gene/compound names like "Aspirin" or "5280343"
    if re.fullmatch(r"[A-Za-z0-9_-]+", text):
        return False
    from rdkit import RDLogger

    RDLogger.DisableLog("rdApp.*")
    try:
        mol = Chem.MolFromSmiles(text)
    finally:
        RDLogger.EnableLog("rdApp.*")
    return mol is not None and mol.GetNumAtoms() >= 3


def _build_3d_sdf_from_mol(mol: Chem.Mol, out_sdf: Path, name: str) -> Chem.Mol:
    mol_h = Chem.AddHs(mol)
    params = AllChem.ETKDGv3()
    params.randomSeed = 42
    rc = AllChem.EmbedMolecule(mol_h, params)
    if rc != 0:
        rc = AllChem.EmbedMolecule(mol_h, randomSeed=42, useRandomCoords=True)
    if rc != 0:
        raise RuntimeError(f"RDKit failed to generate 3D conformer for ligand '{name}'")
    try:
        if AllChem.MMFFHasAllMoleculeParams(mol_h):
            AllChem.MMFFOptimizeMolecule(mol_h, maxIters=500)
        else:
            AllChem.UFFOptimizeMolecule(mol_h, maxIters=500)
    except Exception:
        pass
    mol_h.SetProp("_Name", name)
    writer = Chem.SDWriter(str(out_sdf))
    writer.write(mol_h)
    writer.close()
    return mol_h


def resolve_ligand(ligand_query: str, job_dir: Path) -> dict[str, Any]:
    """Resolve a compound name (CN/EN), CID, SMILES, or local file into a 3D SDF."""
    raw_query = ligand_query.strip()
    out_sdf = job_dir / "ligand_input.sdf"

    # 1) Local file path
    local_candidate = Path(raw_query).expanduser()
    if local_candidate.is_file():
        ext = local_candidate.suffix.lower()
        mol = None
        if ext in {".sdf", ".mol"}:
            suppl = Chem.SDMolSupplier(str(local_candidate), removeHs=False)
            mol = next((m for m in suppl if m is not None), None)
        elif ext == ".mol2":
            mol = Chem.MolFromMol2File(str(local_candidate), removeHs=False)
        elif ext == ".pdb":
            mol = Chem.MolFromPDBFile(str(local_candidate), removeHs=False)
        if mol is None:
            raise ValueError(f"Could not parse local ligand file: {local_candidate}")
        name = local_candidate.stem
        if mol.GetNumConformers() == 0 or not mol.GetConformer().Is3D():
            mol = _build_3d_sdf_from_mol(Chem.RemoveHs(mol), out_sdf, name)
        else:
            mol_h = Chem.AddHs(mol, addCoords=True)
            mol_h.SetProp("_Name", name)
            w = Chem.SDWriter(str(out_sdf))
            w.write(mol_h)
            w.close()
            mol = mol_h
        return _ligand_metadata(mol, name=name, source="local_file", sdf_path=out_sdf, cid=None)

    # 2) Direct SMILES
    if _looks_like_smiles(raw_query):
        smiles = raw_query[7:].strip() if raw_query.lower().startswith("smiles:") else raw_query
        mol = Chem.MolFromSmiles(smiles)
        if mol is None:
            raise ValueError(f"Invalid SMILES string: {smiles}")
        mol3d = _build_3d_sdf_from_mol(mol, out_sdf, name="Ligand")
        return _ligand_metadata(mol3d, name="Ligand", source="smiles", sdf_path=out_sdf, cid=None)

    # 3) Translate Chinese common compound aliases
    mapped_query = CHINESE_LIGAND_ALIASES.get(raw_query, raw_query)

    # 4) PubChem lookup by CID or name
    cid_match = re.fullmatch(r"(?:CID[:\s]*)?(\d+)", mapped_query, flags=re.IGNORECASE)
    cid: int | None = None
    canonical_name = mapped_query

    if cid_match:
        cid = int(cid_match.group(1))
    else:
        encoded = urllib.parse.quote(mapped_query, safe="")
        resp = requests.get(
            f"{PUBCHEM_BASE}/compound/name/{encoded}/cids/JSON",
            timeout=HTTP_TIMEOUT,
        )
        if resp.status_code == 200:
            cids = resp.json().get("IdentifierList", {}).get("CID", [])
            if cids:
                cid = int(cids[0])
        if cid is None:
            raise ValueError(
                f"Could not resolve ligand '{raw_query}' (mapped: '{mapped_query}') in PubChem. "
                "Try providing the standard English name, PubChem CID, or SMILES string."
            )

    # Fetch properties (IUPAC/Title + CanonicalSMILES)
    smiles_from_pubchem: str | None = None
    prop_resp = requests.get(
        f"{PUBCHEM_BASE}/compound/cid/{cid}/property/CanonicalSMILES,ConnectivitySMILES,Title/JSON",
        timeout=HTTP_TIMEOUT,
    )
    if prop_resp.status_code == 200:
        props = prop_resp.json().get("PropertyTable", {}).get("Properties", [])
        if props:
            p0 = props[0]
            smiles_from_pubchem = p0.get("CanonicalSMILES") or p0.get("ConnectivitySMILES")
            if p0.get("Title") and raw_query == mapped_query and cid_match:
                canonical_name = str(p0["Title"])
            elif p0.get("Title") and raw_query != mapped_query:
                canonical_name = mapped_query

    # Prefer PubChem 3D SDF; fallback to RDKit ETKDGv3 3D generation
    sdf_resp = requests.get(
        f"{PUBCHEM_BASE}/compound/cid/{cid}/SDF?record_type=3d",
        timeout=HTTP_TIMEOUT,
    )
    mol3d: Chem.Mol | None = None
    source = "pubchem_3d"
    if sdf_resp.status_code == 200 and "M  END" in sdf_resp.text:
        tmp_sdf = job_dir / "_pubchem_3d.sdf"
        tmp_sdf.write_text(sdf_resp.text, encoding="utf-8")
        suppl = Chem.SDMolSupplier(str(tmp_sdf), removeHs=False)
        mol_loaded = next((m for m in suppl if m is not None), None)
        tmp_sdf.unlink(missing_ok=True)
        if mol_loaded is not None:
            mol3d = Chem.AddHs(mol_loaded, addCoords=True)
            mol3d.SetProp("_Name", canonical_name)
            w = Chem.SDWriter(str(out_sdf))
            w.write(mol3d)
            w.close()

    if mol3d is None:
        if not smiles_from_pubchem:
            raise RuntimeError(f"PubChem CID {cid} returned neither 3D SDF nor SMILES.")
        mol2d = Chem.MolFromSmiles(smiles_from_pubchem)
        if mol2d is None:
            raise RuntimeError(f"RDKit could not parse PubChem SMILES: {smiles_from_pubchem}")
        mol3d = _build_3d_sdf_from_mol(mol2d, out_sdf, name=canonical_name)
        source = "pubchem_smiles_etkdg3d"

    return _ligand_metadata(mol3d, name=canonical_name, source=source, sdf_path=out_sdf, cid=cid)


def _ligand_metadata(
    mol: Chem.Mol,
    *,
    name: str,
    source: str,
    sdf_path: Path,
    cid: int | None,
) -> dict[str, Any]:
    mol_no_h = Chem.RemoveHs(mol)
    return {
        "name": name,
        "source": source,
        "pubchem_cid": cid,
        "smiles": Chem.MolToSmiles(mol_no_h, canonical=True),
        "formula": rdMolDescriptors.CalcMolFormula(mol_no_h),
        "molecular_weight": round(float(Descriptors.MolWt(mol_no_h)), 2),
        "heavy_atoms": int(mol_no_h.GetNumHeavyAtoms()),
        "rotatable_bonds": int(rdMolDescriptors.CalcNumRotatableBonds(mol_no_h)),
        "sdf_path": str(sdf_path),
    }


def _query_uniprot(target_query: str, species: str) -> tuple[str | None, str | None]:
    """Resolve a gene symbol / protein name to a reviewed UniProt accession."""
    if re.fullmatch(r"[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9]([A-Z][A-Z0-9]{2}[0-9]){1,2}", target_query):
        return target_query.upper(), target_query.upper()

    organism_filter = "organism_id:9606" if species.lower() in {"homo sapiens", "human", "9606"} else f'organism_name:"{species}"'
    for q in [
        f"gene_exact:{target_query} AND {organism_filter} AND reviewed:true",
        f"({target_query}) AND {organism_filter} AND reviewed:true",
    ]:
        resp = requests.get(
            UNIPROT_SEARCH_URL,
            params={"query": q, "format": "json", "size": 3},
            timeout=HTTP_TIMEOUT,
        )
        if resp.status_code == 200:
            results = resp.json().get("results", [])
            if results:
                acc = results[0].get("primaryAccession")
                protein_name = (
                    results[0]
                    .get("proteinDescription", {})
                    .get("recommendedName", {})
                    .get("fullName", {})
                    .get("value")
                )
                return acc, protein_name
    return None, None


def _search_rcsb_by_uniprot(uniprot_id: str, limit: int = 25) -> list[str]:
    payload = {
        "query": {
            "type": "group",
            "logical_operator": "and",
            "nodes": [
                {
                    "type": "terminal",
                    "service": "text",
                    "parameters": {
                        "attribute": "rcsb_polymer_entity_container_identifiers.reference_sequence_identifiers.database_accession",
                        "operator": "exact_match",
                        "value": uniprot_id,
                    },
                },
                {
                    "type": "terminal",
                    "service": "text",
                    "parameters": {
                        "attribute": "exptl.method",
                        "operator": "exact_match",
                        "value": "X-RAY DIFFRACTION",
                    },
                },
            ],
        },
        "request_options": {
            "paginate": {"start": 0, "rows": limit},
            "sort": [{"sort_by": "rcsb_entry_info.resolution_combined", "direction": "asc"}],
        },
        "return_type": "entry",
    }
    resp = requests.post(RCSB_SEARCH_URL, json=payload, timeout=HTTP_TIMEOUT)
    if resp.status_code != 200:
        return []
    return [r["identifier"] for r in resp.json().get("result_set", []) if "identifier" in r]


def _fetch_rcsb_entry_details(pdb_ids: list[str]) -> list[dict[str, Any]]:
    if not pdb_ids:
        return []
    query = """
    query($ids: [String!]!) {
      entries(entry_ids: $ids) {
        rcsb_id
        struct { title }
        exptl { method }
        rcsb_entry_info {
          resolution_combined
          deposited_atom_count
          nonpolymer_entity_count
        }
        nonpolymer_entities {
          nonpolymer_comp {
            chem_comp {
              id
              name
              formula_weight
            }
          }
          rcsb_nonpolymer_entity_container_identifiers {
            auth_asym_ids
          }
        }
      }
    }
    """
    resp = requests.post(
        RCSB_GRAPHQL_URL,
        json={"query": query, "variables": {"ids": pdb_ids}},
        timeout=HTTP_TIMEOUT,
    )
    if resp.status_code != 200:
        return []
    return resp.json().get("data", {}).get("entries", []) or []


def _rank_pdb_entries(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Score PDB entries: prefer Holo X-ray structures with real drug-like ligand and high resolution."""
    ranked: list[dict[str, Any]] = []
    for entry in entries:
        if not entry:
            continue
        pdb_id = entry["rcsb_id"]
        info = entry.get("rcsb_entry_info") or {}
        res_list = info.get("resolution_combined") or []
        resolution = float(res_list[0]) if res_list else 9.9
        method = ((entry.get("exptl") or [{}])[0] or {}).get("method", "UNKNOWN")

        valid_ligands: list[dict[str, Any]] = []
        for npe in entry.get("nonpolymer_entities") or []:
            cc = ((npe.get("nonpolymer_comp") or {}).get("chem_comp")) or {}
            comp_id = str(cc.get("id") or "").upper()
            fw = float(cc.get("formula_weight") or 0.0)
            chains = (npe.get("rcsb_nonpolymer_entity_container_identifiers") or {}).get("auth_asym_ids") or []
            if comp_id and comp_id not in EXCLUDED_COMP_IDS and 120.0 <= fw <= 1200.0:
                valid_ligands.append(
                    {
                        "comp_id": comp_id,
                        "name": cc.get("name") or comp_id,
                        "formula_weight": round(fw, 2),
                        "chains": chains,
                    }
                )

        # Higher score is better: Holo bonus (+100), X-ray bonus (+10), resolution bonus
        is_holo = len(valid_ligands) > 0
        best_lig = max(valid_ligands, key=lambda x: x["formula_weight"]) if valid_ligands else None
        score = (100.0 if is_holo else 0.0) + (10.0 if "X-RAY" in method.upper() else 0.0) - resolution * 5.0
        if resolution <= 2.5:
            score += 8.0

        ranked.append(
            {
                "pdb_id": pdb_id,
                "title": (entry.get("struct") or {}).get("title", ""),
                "method": method,
                "resolution": round(resolution, 2) if resolution < 9.0 else None,
                "is_holo": is_holo,
                "cocrystal_ligand": best_lig,
                "all_valid_ligands": valid_ligands,
                "score": round(score, 2),
            }
        )
    ranked.sort(key=lambda x: x["score"], reverse=True)
    return ranked


def _extract_cocrystal_box(structure_path: Path, comp_id: str | None) -> dict[str, Any] | None:
    """Extract centroid, bounding box, and chain of the target co-crystal ligand from mmCIF/PDB."""
    import biotite.structure as struc
    import biotite.structure.io.pdb as pdb_io
    import biotite.structure.io.pdbx as pdbx_io

    if structure_path.suffix.lower() == ".cif":
        cif = pdbx_io.CIFFile.read(str(structure_path))
        atoms = pdbx_io.get_structure(cif, model=1, use_author_fields=True)
    else:
        pdb_f = pdb_io.PDBFile.read(str(structure_path))
        atoms = pdb_io.get_structure(pdb_f, model=1)

    non_aa = atoms[~struc.filter_amino_acids(atoms)]
    if len(non_aa) == 0:
        return None

    chosen_mask = None
    chosen_comp = comp_id.upper() if comp_id else None

    if chosen_comp:
        mask = non_aa.res_name == chosen_comp
        if mask.any():
            chosen_mask = mask

    if chosen_mask is None:
        # Auto-pick largest non-excluded hetero residue
        best_count = 0
        for res_name in set(str(r).upper() for r in non_aa.res_name):
            if res_name in EXCLUDED_COMP_IDS:
                continue
            m = non_aa.res_name == res_name
            # Pick first instance by (chain, res_id)
            sub = non_aa[m]
            first_chain = sub.chain_id[0]
            first_resid = sub.res_id[0]
            inst = m & (non_aa.chain_id == first_chain) & (non_aa.res_id == first_resid)
            heavy = inst & (non_aa.element != "H")
            if int(heavy.sum()) >= 8 and int(heavy.sum()) > best_count:
                best_count = int(heavy.sum())
                chosen_mask = inst
                chosen_comp = res_name

    if chosen_mask is None:
        return None

    sub = non_aa[chosen_mask]
    # Keep a single residue instance (first chain + first res_id)
    first_chain = str(sub.chain_id[0])
    first_resid = int(sub.res_id[0])
    inst_atoms = sub[(sub.chain_id == first_chain) & (sub.res_id == first_resid)]
    coords = inst_atoms.coord
    if len(coords) == 0:
        return None

    c_min = coords.min(axis=0)
    c_max = coords.max(axis=0)
    center = ((c_min + c_max) / 2.0).tolist()
    extent = (c_max - c_min).tolist()
    # Padding +8 Å around co-crystal ligand, clamped to [20, 32] Å for robust Vina sampling
    box_size = [round(min(32.0, max(20.0, e + 8.0)), 2) for e in extent]

    # Also find the nearest polymer chain to this ligand so PDBFixer preserves the exact binding chain
    prot = atoms[struc.filter_amino_acids(atoms)]
    target_chain = first_chain
    if len(prot) > 0:
        # Check if first_chain actually exists among amino acids; otherwise nearest chain
        prot_chains = set(str(c) for c in prot.chain_id)
        if first_chain not in prot_chains:
            dists = ((prot.coord - ((c_min + c_max) / 2.0)) ** 2).sum(axis=1)
            target_chain = str(prot.chain_id[int(dists.argmin())])

    return {
        "comp_id": chosen_comp,
        "ligand_chain": first_chain,
        "protein_chain": target_chain,
        "res_id": first_resid,
        "center": [round(float(x), 3) for x in center],
        "size": box_size,
        "heavy_atom_count": int((inst_atoms.element != "H").sum()),
    }


def resolve_receptor(
    target_query: str,
    job_dir: Path,
    species: str = "Homo sapiens",
    preferred_pdb_id: str | None = None,
) -> dict[str, Any]:
    """Resolve a target gene/protein name, PDB ID, UniProt ID, or local file into a receptor structure."""
    raw_query = target_query.strip()

    # 1) Local structure file
    local_file = Path(raw_query).expanduser()
    if local_file.is_file():
        ext = local_file.suffix.lower()
        if ext not in {".pdb", ".cif", ".mmcif"}:
            raise ValueError(f"Unsupported local receptor format: {local_file}")
        dst = job_dir / f"receptor_raw{'.cif' if ext in {'.cif', '.mmcif'} else '.pdb'}"
        shutil.copy2(local_file, dst)
        cocrystal = _extract_cocrystal_box(dst, comp_id=None)
        return {
            "target_name": local_file.stem,
            "source": "local_file",
            "pdb_id": None,
            "uniprot_id": None,
            "resolution": None,
            "raw_path": str(dst),
            "is_holo": cocrystal is not None,
            "cocrystal_pocket": cocrystal,
            "candidates": [],
        }

    # 2) Explicit PDB ID (4 chars like 1M17 or extended pdb_00001M17)
    pdb_query = (preferred_pdb_id or raw_query).strip()
    pdb_match = re.fullmatch(r"(?:pdb_0000)?([0-9][A-Za-z0-9]{3})", pdb_query, flags=re.IGNORECASE)
    if pdb_match:
        pdb_id = pdb_match.group(1).upper()
        entries = _fetch_rcsb_entry_details([pdb_id])
        ranked = _rank_pdb_entries(entries)
        if not ranked:
            raise ValueError(f"PDB ID '{pdb_id}' not found in RCSB PDB.")
        chosen = ranked[0]
        raw_path = _download_rcsb_structure(pdb_id, job_dir)
        comp_id = chosen["cocrystal_ligand"]["comp_id"] if chosen.get("cocrystal_ligand") else None
        cocrystal = _extract_cocrystal_box(raw_path, comp_id=comp_id)
        return {
            "target_name": raw_query if raw_query.upper() != pdb_id else pdb_id,
            "title": chosen["title"],
            "source": "rcsb_pdb",
            "pdb_id": pdb_id,
            "uniprot_id": None,
            "resolution": chosen["resolution"],
            "method": chosen["method"],
            "raw_path": str(raw_path),
            "is_holo": cocrystal is not None,
            "cocrystal_pocket": cocrystal,
            "candidates": ranked[:5],
        }

    # 3) Gene symbol / protein name / UniProt ID -> UniProt -> RCSB PDB -> fallback AlphaFold DB
    uniprot_id, full_name = _query_uniprot(raw_query, species=species)
    if not uniprot_id:
        raise ValueError(
            f"Could not find reviewed UniProt entry for target '{raw_query}' ({species}). "
            "Try providing an explicit PDB ID (e.g. '1M17') or UniProt accession (e.g. 'P00533')."
        )

    pdb_ids = _search_rcsb_by_uniprot(uniprot_id, limit=25)
    ranked = _rank_pdb_entries(_fetch_rcsb_entry_details(pdb_ids))

    if ranked:
        chosen = ranked[0]
        pdb_id = chosen["pdb_id"]
        raw_path = _download_rcsb_structure(pdb_id, job_dir)
        comp_id = chosen["cocrystal_ligand"]["comp_id"] if chosen.get("cocrystal_ligand") else None
        cocrystal = _extract_cocrystal_box(raw_path, comp_id=comp_id)
        return {
            "target_name": raw_query,
            "protein_full_name": full_name,
            "title": chosen["title"],
            "source": "rcsb_pdb",
            "pdb_id": pdb_id,
            "uniprot_id": uniprot_id,
            "resolution": chosen["resolution"],
            "method": chosen["method"],
            "raw_path": str(raw_path),
            "is_holo": cocrystal is not None,
            "cocrystal_pocket": cocrystal,
            "candidates": ranked[:5],
        }

    # 4) Fallback to AlphaFold DB
    af_resp = requests.get(f"{ALPHAFOLD_API_URL}/{uniprot_id}", timeout=HTTP_TIMEOUT)
    if af_resp.status_code == 200:
        af_items = af_resp.json()
        if af_items:
            cif_url = af_items[0].get("cifUrl") or af_items[0].get("pdbUrl")
            if cif_url:
                ext = ".cif" if cif_url.endswith(".cif") else ".pdb"
                raw_path = job_dir / f"receptor_raw{ext}"
                dl = requests.get(cif_url, timeout=HTTP_TIMEOUT)
                dl.raise_for_status()
                raw_path.write_bytes(dl.content)
                return {
                    "target_name": raw_query,
                    "protein_full_name": full_name,
                    "title": f"AlphaFold predicted structure for {uniprot_id}",
                    "source": "alphafold_db",
                    "pdb_id": f"AF-{uniprot_id}",
                    "uniprot_id": uniprot_id,
                    "resolution": None,
                    "method": "ALPHAFOLD",
                    "raw_path": str(raw_path),
                    "is_holo": False,
                    "cocrystal_pocket": None,
                    "candidates": [],
                }

    raise RuntimeError(f"No experimental PDB or AlphaFold structure found for '{raw_query}' (UniProt: {uniprot_id}).")


def _download_rcsb_structure(pdb_id: str, job_dir: Path) -> Path:
    cif_path = job_dir / f"{pdb_id}.cif"
    resp = requests.get(f"https://files.rcsb.org/download/{pdb_id}.cif", timeout=HTTP_TIMEOUT)
    if resp.status_code == 200:
        cif_path.write_bytes(resp.content)
        return cif_path
    pdb_path = job_dir / f"{pdb_id}.pdb"
    resp2 = requests.get(f"https://files.rcsb.org/download/{pdb_id}.pdb", timeout=HTTP_TIMEOUT)
    resp2.raise_for_status()
    pdb_path.write_bytes(resp2.content)
    return pdb_path


def run_resolve_job(
    *,
    ligand_query: str,
    target_query: str,
    species: str = "Homo sapiens",
    preferred_pdb_id: str | None = None,
    job_id: str | None = None,
) -> dict[str, Any]:
    safe_id = sanitize_job_id(job_id)
    job_dir = get_job_dir(safe_id, create=True)
    ligand = resolve_ligand(ligand_query, job_dir)
    receptor = resolve_receptor(
        target_query,
        job_dir,
        species=species,
        preferred_pdb_id=preferred_pdb_id,
    )
    state: dict[str, Any] = {
        "job_id": safe_id,
        "job_dir": str(job_dir),
        "stage": "resolved",
        "ligand": ligand,
        "receptor": receptor,
        "docking": None,
        "interactions": None,
        "scene": {
            "rot_x": 0.0,
            "rot_y": 0.0,
            "rot_z": 0.0,
            "zoom_factor": 1.0,
            "foreground_slab": 4.5,
            "style_preset": "sci_blue",
            "max_2d_vdw": 8,
            "hidden_residues": [],
            "iteration": 0,
            "best_score": -1.0,
            "history": [],
        },
        "render": None,
        "deliverables": None,
    }
    save_job_state(job_dir, state)
    return {
        "job_id": safe_id,
        "job_dir": str(job_dir),
        "ligand": ligand,
        "receptor": receptor,
    }
