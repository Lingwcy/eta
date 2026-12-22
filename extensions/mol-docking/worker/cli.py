"""JSON-in / JSON-out CLI bridge invoked by the Eta / Pi plugin."""

from __future__ import annotations

import argparse
import importlib.metadata
import importlib.util
import json
import shutil
import sys
import traceback
from typing import Any

from .config import JOBS_ROOT, resolve_p2rank_bin


def _pkg_version(import_name: str, dist_name: str | None = None) -> str | None:
    if importlib.util.find_spec(import_name) is None:
        return None
    for candidate in filter(None, (dist_name, import_name)):
        try:
            return importlib.metadata.version(candidate)
        except importlib.metadata.PackageNotFoundError:
            continue
    return "installed"


def _health() -> dict[str, Any]:
    versions = {
        "pymol": _pkg_version("pymol", "pymol-open-source") or _pkg_version("pymol"),
        "rdkit": _pkg_version("rdkit"),
        "openmm": _pkg_version("openmm"),
        "vina": _pkg_version("vina"),
        "prolif": _pkg_version("prolif"),
        "meeko": _pkg_version("meeko"),
        "pdbfixer": _pkg_version("pdbfixer"),
        "posebusters": _pkg_version("posebusters"),
    }
    missing = [name for name, ver in versions.items() if ver is None]
    if missing:
        raise RuntimeError(f"Missing required Python packages in runtime: {', '.join(missing)}")

    return {
        "status": "ok",
        "runtime": "pixi-native",
        "python": sys.executable,
        "jobs_root": str(JOBS_ROOT),
        "p2rank_available": resolve_p2rank_bin() is not None,
        "java_available": shutil.which("java") is not None,
        "versions": versions,
    }


def _dispatch(command: str, payload: dict[str, Any]) -> Any:
    if command == "health":
        return _health()
    if command == "resolve":
        from .resolver import run_resolve_job

        return run_resolve_job(**payload)
    if command == "dock":
        from .docking import run_docking_job

        return run_docking_job(**payload)
    if command == "interactions":
        from .interactions import run_interactions_job

        return run_interactions_job(**payload)
    if command == "render_preview":
        from .pipeline import run_render_preview

        return run_render_preview(**payload)
    if command == "adjust_scene":
        from .pipeline import run_adjust_scene

        return run_adjust_scene(**payload)
    if command == "export":
        from .pipeline import run_export_deliverables

        return run_export_deliverables(**payload)
    if command == "run_all":
        from .pipeline import run_full_pipeline

        return run_full_pipeline(**payload)
    raise ValueError(f"Unknown command: {command}")


COMMANDS = (
    "adjust_scene",
    "dock",
    "export",
    "health",
    "interactions",
    "render_preview",
    "resolve",
    "run_all",
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Eta Molecular Docking Worker CLI")
    parser.add_argument("command", choices=COMMANDS)
    parser.add_argument("--payload", default="{}", help="JSON payload string")
    args = parser.parse_args()

    try:
        payload = json.loads(args.payload)
        if not isinstance(payload, dict):
            raise ValueError("Payload must be a JSON object")
        result = _dispatch(args.command, payload)
        sys.stdout.write(json.dumps({"ok": True, "data": result}, ensure_ascii=False) + "\n")
    except Exception as exc:
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "error": str(exc),
                    "traceback": traceback.format_exc(limit=8),
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        sys.exit(1)


if __name__ == "__main__":
    main()
