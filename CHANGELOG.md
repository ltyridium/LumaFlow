# 更新记录

## 2.0.0-alpha.1 · 预览版

基于 Rust 核心引擎与 Tauri Studio 重写的新一代 LumaFlow 首个公开预览版。

- **多歌曲与双时间基准编排**：同一场节目支持多首歌、独立拍速与段落标记；音乐片段跟随 BPM / 拍位自动伸缩，串场片段按媒体毫秒精准卡点；支持分组、预设颜色、亮度包络与硬件闪烁（`FN 1–3`）。
- **波形、频谱与音乐结构分析**：按需加载低通波形、分块频谱与段落标记，内置基础曲式分析，并支持调用可选本地模型（All-In-One）或导入外部结构 JSON。
- **Studio 离线版**随附 FFmpeg、FFprobe、Python 及单模型和三模型识别环境。普通版可在「文件 → 配置 All-In-One…」按需部署或导入本机已有的环境。两种版本均提供 Windows x64 安装包和便携包。
- **工程与演出包**：Studio 保存可读的 `.luma` 参数化工程，支持导出完整或轻量 `.lumashow` 演出包，并内置串口 / UDP 实时输出与声画延迟补偿。
- **CLI 与 [AI 协作](skills/lumaflow/README.md)**　`lumaflow guide` 和 `guide --schema` 内置操作说明和参数参考。DSH 等本机助手可直接编辑文件，也可从 Studio 一次复制协作指令，连续修改当前时间轴。可信脚本可单独启用「脚本控制」。Windows 安装包与便携包均随附 CLI、协作指南和可选 Skill。
- **真实演出示例与在线交互展示**：随仓库附带脱敏后的 2025《流光协奏》官方回放全场灯控工程（纯灯光数据，不含官方音视频），同步上线零构建、可离线运行的《流光 / Light me up》交互式项目主页。
- **1.x 迁移与分发**：支持将 1.x 的 10CH CSV 导入为 Legacy 底轨并叠加新效果，同时支持重采样导出回 10CH CSV；GitHub Actions 自动校验并构建 Windows x64 安装版与便携包（注册 `.luma` 文件关联）。

已有 1.x 用户升级前请先查看 [从旧版迁移](README.md#从旧版迁移)。软件版本、工程格式（`.luma` v2）与演出包格式（`.lumashow` v1）各自独立演进。

## 1.x

[1.x 历史更新记录](https://github.com/ltyridium/LumaFlow/blob/9f1b931bb0066a60317f912ddef3e381544d9507/CHANGELOG.md) · [历史发行包](https://github.com/ltyridium/LumaFlow/releases)
