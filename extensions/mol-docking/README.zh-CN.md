面向科研与药物发现的端到端可选插件：只需在 Eta 对话中输入化合物与靶点名称（或本地结构文件），即可自动完成结构解析、口袋识别、分子对接、相互作用分析，并输出 **SCI 出版级 3D/2D 三联图** 与可交互文件。

> **零负担隔离架构**：未启用时不加载工具、不占上下文 Token、不启动任何后台进程；所有计算依赖运行在独立的 Pixi 隔离环境中，支持一键安装与一键卸载。

## 核心流水线

1. **智能结构选型与清洗**：自动识别中英文化合物名称、PubChem CID、SMILES 及本地 SDF/MOL2/PDB；对靶点自动检索 RCSB X-ray Holo 复合物结构（排除结晶缓冲剂与溶剂），无晶体结构时自动回退至 AlphaFold DB。
2. **全自动对接与物理合理性校验**：通过 PDBFixer 修复缺损原子与质子化，结合共晶口袋或 P2Rank 机器学习口袋预测运行 AutoDock Vina 1.2，并经 PoseBusters 过滤消除立体化学冲突。
3. **统一相互作用中间层**：基于 OpenMM 精确拓扑与 ProLIF 提取氢键、疏水作用、π–π 堆积、阳离子-π、盐桥及卤键，3D 与 2D 视图共享同一套相互作用标注。
4. **SCI 出版级视觉自动审图**：使用 Open-Source PyMOL 结合视角熵相机优化、前景遮挡透明化、无边框残基矢量标注与 Discovery Studio 球棍风格 2D SVG，自动评估遮挡率并支持多套顶刊配色（`sci_blue` / `sci_pink` / `sci_mint`）。

## 交付物清单

| 文件                                          | 用途                                                 |
| --------------------------------------------- | ---------------------------------------------------- |
| `triptych_300dpi.png` / `triptych_500dpi.png` | SCI 出版级 3D 全局 + 3D 局部放大 + 2D 相互作用三联图 |
| `triptych.pdf` / `triptych.svg`               | 无损矢量文件，可直接导入 Illustrator / Inkscape 微调 |
| `complex_session.pse`                         | 可在 PyMOL 中二次编辑的完整工程文件                  |
| `preview_3d_molstar.html`                     | 独立离线可交互 WebGL 3D 视图（Mol*）                 |
| `interactive_2d.html`                         | 支持鼠标拖拽微调残基位置并实时导出 SVG 的 2D 视图    |

## 开源商用合规

所有底层组件均采用商业友好的开源协议：Open-Source PyMOL（BSD-like）、AutoDock Vina（Apache-2.0）、RDKit（BSD-3-Clause）、ProLIF（Apache-2.0）、Meeko（LGPL-2.1）、PDBFixer / OpenMM（MIT / LGPL）、PoseBusters（BSD-3-Clause）、P2Rank（MIT）、CairoSVG（LGPL-3.0）、Mol*（MIT）。
