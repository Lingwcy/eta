"""Optional persistent HTTP server for instant low-latency molecular docking worker calls."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, HTTPException

from .cli import DISPATCH

app = FastAPI(title="Eta Molecular Docking Worker", version="0.1.0")


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "data": DISPATCH["health"]({})}


@app.post("/rpc/{command}")
def rpc(command: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    fn = DISPATCH.get(command)
    if fn is None:
        raise HTTPException(status_code=404, detail=f"Unknown command: {command}")
    try:
        data = fn(payload or {})
        return {"ok": True, "data": data}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
