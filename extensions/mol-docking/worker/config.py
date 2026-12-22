"""Shared paths, constants, and job state persistence for the molecular worker."""

from __future__ import annotations

import json
import os
import re
import shutil
import uuid
from pathlib import Path
from typing import Any

EXTENSION_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_JOBS_ROOT = Path.home() / ".eta" / "mol-docking" / "jobs"
JOBS_ROOT = Path(os.environ.get("ETA_MOL_JOBS_DIR", str(DEFAULT_JOBS_ROOT))).expanduser().resolve()


def resolve_p2rank_bin() -> str | None:
    env_bin = os.environ.get("ETA_MOL_P2RANK_BIN")
    if env_bin and Path(env_bin).is_file():
        return env_bin
    runtime_root = os.environ.get("ETA_PLUGIN_RUNTIME_DIR")
    if runtime_root:
        rt_bin = Path(runtime_root).expanduser().resolve() / ".p2rank" / "prank"
        if rt_bin.is_file():
            return str(rt_bin)
    local_bin = EXTENSION_ROOT / ".p2rank" / "prank"
    if local_bin.is_file():
        return str(local_bin)
    found = shutil.which("prank")
    return found


# Common crystallization additives, buffers, ions, and solvents to exclude when
# selecting biologically relevant co-crystallized ligands (CryptoBank-style list).
EXCLUDED_COMP_IDS: frozenset[str] = frozenset(
    {
        "HOH", "WAT", "DOD",
        "EDO", "GOL", "PEG", "PGE", "PG4", "1PE", "P6G", "P33", "MPD", "DMS", "DMSO",
        "SO4", "PO4", "NO3", "CO3", "ACT", "ACE", "ACY", "FMT", "CIT", "FLC", "TAR",
        "TRS", "EPE", "MES", "MOPS", "BES", "BIS", "HEP", "HEPES", "BCT", "BME", "DTT",
        "NA", "CL", "K", "MG", "CA", "ZN", "MN", "FE", "FE2", "CU", "CO", "NI", "BR",
        "IOD", "F", "LI", "CS", "RB", "SR", "BA", "CD", "HG", "PB", "PT", "AU", "AG",
        "UNL", "UNK", "UNX", "NAG", "BMA", "MAN", "FUC", "GAL", "SIA", "NDG", "GLC",
        "MLI", "SUC", "TRE", "IMD", "EOH", "IPA", "MOH", "ACN", "BOG", "LDA",
        "OLC", "OLA", "PLM", "MYR", "STE", "CLR", "POP", "PEF", "LMT", "DDM", "C8E",
    }
)

# Common Chinese TCM / pharmaceutical compound name aliases -> English / PubChem query
CHINESE_LIGAND_ALIASES: dict[str, str] = {
    "槲皮素": "Quercetin",
    "山奈酚": "Kaempferol",
    "木犀草素": "Luteolin",
    "芹菜素": "Apigenin",
    "黄芩素": "Baicalein",
    "黄芩苷": "Baicalin",
    "汉黄芩素": "Wogonin",
    "小檗碱": "Berberine",
    "盐酸小檗碱": "Berberine",
    "姜黄素": "Curcumin",
    "白藜芦醇": "Resveratrol",
    "葛根素": "Puerarin",
    "丹参酮IIA": "Tanshinone IIA",
    "丹参酮iia": "Tanshinone IIA",
    "隐丹参酮": "Cryptotanshinone",
    "丹酚酸B": "Salvianolic acid B",
    "甘草酸": "Glycyrrhizin",
    "甘草次酸": "Glycyrrhetinic acid",
    "甘草素": "Liquiritigenin",
    "异甘草素": "Isoliquiritigenin",
    "人参皂苷Rg1": "Ginsenoside Rg1",
    "人参皂苷Rb1": "Ginsenoside Rb1",
    "人参皂苷Rg3": "Ginsenoside Rg3",
    "青蒿素": "Artemisinin",
    "双氢青蒿素": "Dihydroartemisinin",
    "紫杉醇": "Paclitaxel",
    "阿司匹林": "Aspirin",
    "布洛芬": "Ibuprofen",
    "厄洛替尼": "Erlotinib",
    "吉非替尼": "Gefitinib",
    "奥希替尼": "Osimertinib",
    "伊马替尼": "Imatinib",
    "索拉非尼": "Sorafenib",
    "表没食子儿茶素没食子酸酯": "Epigallocatechin gallate",
    "EGCG": "Epigallocatechin gallate",
    "熊果酸": "Ursolic acid",
    "齐墩果酸": "Oleanolic acid",
    "绿原酸": "Chlorogenic acid",
    "阿魏酸": "Ferulic acid",
    "咖啡酸": "Caffeic acid",
    "没食子酸": "Gallic acid",
    "儿茶素": "Catechin",
    "柚皮素": "Naringenin",
    "橙皮苷": "Hesperidin",
    "芦丁": "Rutin",
    "异鼠李素": "Isorhamnetin",
    "β-谷甾醇": "Beta-sitosterol",
    "豆甾醇": "Stigmasterol",
    "大黄素": "Emodin",
    "大黄酸": "Rhein",
    "苦参碱": "Matrine",
    "氧化苦参碱": "Oxymatrine",
    "川芎嗪": "Ligustrazine",
    "芍药苷": "Paeoniflorin",
    "黄芪甲苷": "Astragaloside IV",
}


def sanitize_job_id(job_id: str | None = None) -> str:
    if not job_id:
        return f"job_{uuid.uuid4().hex[:12]}"
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", job_id.strip())
    if not cleaned or cleaned in {".", ".."}:
        raise ValueError(f"Invalid job_id: {job_id!r}")
    return cleaned


def get_job_dir(job_id: str, create: bool = False) -> Path:
    safe_id = sanitize_job_id(job_id)
    job_dir = (JOBS_ROOT / safe_id).resolve()
    if JOBS_ROOT not in job_dir.parents and job_dir != JOBS_ROOT:
        raise ValueError(f"Job path escapes jobs root: {job_id!r}")
    if create:
        job_dir.mkdir(parents=True, exist_ok=True)
    return job_dir


def state_path(job_dir: Path) -> Path:
    return job_dir / "job_state.json"


def load_job_state(job_id: str) -> tuple[Path, dict[str, Any]]:
    job_dir = get_job_dir(job_id, create=False)
    sp = state_path(job_dir)
    if not sp.exists():
        raise FileNotFoundError(f"Job '{job_id}' not found. Run mol_resolve_structures first.")
    return job_dir, json.loads(sp.read_text(encoding="utf-8"))


def save_job_state(job_dir: Path, state: dict[str, Any]) -> None:
    tmp = state_path(job_dir).with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(state_path(job_dir))
