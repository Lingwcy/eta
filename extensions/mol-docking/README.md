# `@eta-ext/mol-docking` (Optional Pi Extension)

Self-contained AI molecular docking & SCI publication-grade triptych visualization extension for **Pi / Eta**.

## Zero Burden on Eta

- Lives outside `pnpm-workspace.yaml` (`extensions/mol-docking/`) with **zero edits** to Eta core, `package.json`, or `pnpm-lock.yaml`.
- Uses **zero** external npm runtime dependencies (pure Node built-ins + Pi host `peerDependencies`).
- Spawns **zero** background processes when idle; all computation runs lazily in an isolated `pixi` runtime (`.pixi/`, ~2.2 GB + `.p2rank/`, ~360 MB).
- When not enabled in Pi, Eta incurs **0 KB bundle overhead, 0 ms startup cost, and 0 tool tokens**.

## Enable / Disable in Pi

```bash
# 1) Try for a single session (no persistent config changes)
pi -e ./extensions/mol-docking

# 2) Or install persistently for your user account
pi install ./extensions/mol-docking

# 3) Disable / uninstall completely
pi remove ./extensions/mol-docking
```

First-time runtime bootstrap (already done if `.pixi/` exists):

```bash
cd extensions/mol-docking && pixi install
```

Or run `/mol-setup` and `/mol-status` inside Pi.

## Optional Persistent Worker Mode (Instant Sub-second IPC)

By default, the extension calls `pixi run python -m worker.cli` on demand (no daemon needed). If you want zero Python import latency across batch jobs, you can optionally run the local HTTP worker:

```bash
cd extensions/mol-docking && pixi run serve
# Then set ETA_MOL_WORKER_URL=http://127.0.0.1:18420
```

## Outputs per Job (`~/.eta/mol-docking/jobs/<job_id>/`)

- `triptych_300dpi.png` / `triptych_500dpi.png` — SCI publication triptych (Panel A Global 3D + exact red zoom box | Panel B Local 3D + zero-overlap external vector labels | Panel C Discovery Studio style 2D SVG)
- `triptych.pdf` & `triptych.svg` — Lossless editable vector deliverables
- `complex_session.pse` — Editable Open-Source PyMOL session file
- `preview_3d_molstar.html` — Standalone interactive WebGL 3D viewer (Mol*)
- `interactive_2d.html` — Drag-to-tweak 2D interaction diagram with live SVG download

## Open-Source Commercial Compliance

All bundled dependencies use commercial-permissive / server-safe open-source licenses: Open-Source PyMOL (BSD-like; retains copyright notice, no Schrödinger/PyMOL trademark endorsement), AutoDock Vina (Apache-2.0), RDKit (BSD-3-Clause), ProLIF (Apache-2.0), Meeko (LGPL-2.1), PDBFixer/OpenMM (MIT/LGPL), PoseBusters (BSD-3-Clause), P2Rank (MIT), CairoSVG (LGPL-3.0), Mol* (MIT).
