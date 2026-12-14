<p align="center">
  <img src="site/icon.png" width="84" height="84" alt="LumaFlow">
</p>

<h1 align="center">LumaFlow</h1>

<p align="center">
  <strong>参数化、AI-Native 的开源荧光棒灯光编排器</strong><br>
  <sub>Parametric, AI-native lightstick choreography — compose on a musical timeline, output live.</sub>
</p>

<p align="center">
  <a href="https://github.com/ltyridium/LumaFlow/releases"><img src="https://img.shields.io/badge/V2-Alpha-66CCFF?style=flat-square" alt="V2 Alpha"></a>
  <a href="https://github.com/ltyridium/LumaFlow/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/ltyridium/LumaFlow/ci.yml?style=flat-square&label=CI" alt="CI"></a>
  <a href="#从源码运行"><img src="https://img.shields.io/badge/Windows-x64-2f80ed?style=flat-square" alt="Windows x64"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/code-MIT-34c789?style=flat-square" alt="MIT License"></a>
  <a href="https://ltyridium.github.io/LumaFlow/"><img src="https://img.shields.io/badge/demo-%E5%9C%A8%E7%BA%BF%E6%BC%94%E7%A4%BA-a855f7?style=flat-square" alt="在线演示"></a>
</p>

<p align="center">
  <a href="https://ltyridium.github.io/LumaFlow/">在线演示</a> ·
  <a href="https://github.com/ltyridium/LumaFlow/releases">下载</a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="skills/lumaflow/README.md">用 DSH 协作</a> ·
  <a href="#从旧版迁移">1.x 迁移</a> ·
  <a href="#从源码运行">从源码运行</a> ·
  <a href="CHANGELOG.md">更新记录</a> ·
  <a href="https://github.com/ltyridium/LumaFlow/issues">问题反馈</a>
</p>

<p align="center">
  <img src="site/studio.png" width="100%" alt="LumaFlow Studio 编辑 2025《流光协奏》官方回放工程中的《流光 / Light me up》">
  <sub>LumaFlow Studio 编辑 2025《流光协奏》官方回放工程，画面对应《流光 / Light me up》副歌段落</sub>
</p>

---

**LumaFlow（流光）** 得名于洛天依 2025《流光协奏》演唱会曲目《流光 / Light me up》。

LumaFlow V2 基于 **Rust + Tauri + Vue** 重写，由 1.x 的逐帧毫秒表格演进为**参数化灯光编排**与 **AI-Native Ready** 的桌面与命令行工作流：音乐段落以效果片段、预设配色与亮度曲线按节拍组织，串场与视频切点按媒体时间定位；原生 CLI 与 Agent Skill 支持脚本和 AI Agent 参与结构分析、批量修改与帧态校验，创作完成后可直接通过串口 / UDP 输出或打包导出 `.lumashow`。

> [!NOTE]
> **V2 当前处于 Alpha 预览阶段。** [Releases](https://github.com/ltyridium/LumaFlow/releases) 同时保留 1.x 与 V2 版本（V2 请认准 `v2` 标签；若暂未提供构建附件，可[从源码运行](#从源码运行)）。已有 1.x 的 10CH CSV 工程请保留原件，支持直接[导入并迁移至 V2](#从旧版迁移)。

## 在线演示与示例工程

<p align="center">
  <a href="https://ltyridium.github.io/LumaFlow/">
    <img src="site/light-me-up-stage.webp" width="100%" alt="在线交互演示：2025《流光协奏》· 流光 / Light me up">
  </a>
  <sub>点击进入 <a href="https://ltyridium.github.io/LumaFlow/">在线交互演示</a>（本地打开 <code>site/index.html</code> 亦可离线运行）— 灯海色彩与硬件闪烁节奏由 <a href="crates/lumaflow-core/examples/homepage.rs">Rust 核心</a> 计算生成，可在浏览器中直接试播《流光 / Light me up》</sub>
</p>

仓库 `examples/` 目录内置两份示例工程，无需硬件发射器即可在 Studio 中直接打开：

| 示例工程 | 内容 | 使用方式 |
| --- | --- | --- |
| **[`2025-liuguang-official-replay.luma`](examples/2025-liuguang-official-replay.luma)** | 2025《流光协奏》官方回放完整整场灯光与曲目段落 | 选择「流光」，点击「Light me up · Drop」即可直达副歌高潮；导入本地 [B 站官方回放](https://www.bilibili.com/video/BV1B4n4zGEuv/) 可同步观看画面 |
| **[`demo_multisong.luma`](examples/demo_multisong.luma)** | 包含两首歌曲与串场段落的最小示例（兼作测试基准） | 调整第一首歌的 BPM，可直观对比按拍片段与媒体时间片段的行为差异 |

<sub>仓库仅包含纯灯光编排数据，不分发版权音视频；如需对照画面预览，请在本地关联自有媒体文件。</sub>

## 核心特性

- **参数化灯光编排**：以可复用的效果片段、预设色板、亮度包络与音频能量调制（AM / FM）描述灯光，替代手写毫秒帧表。音乐段落绑定歌曲 BPM 与拍位，变速后自动对齐；MC 串场与固定切点按媒体毫秒定位。长视频支持按需加载波形、频谱与音乐结构分析（详见 [音频分析说明](apps/studio/ANALYSIS.md)）。
- **[AI 协作](skills/lumaflow/README.md)**　让 DSH 等本机助手用一个 `lumaflow.exe` 新建、编辑和校验 `.luma` 文件，或直接修改 Studio 中的时间轴。CLI 内置操作说明和补丁格式，无需另装 Skill。
- **面向实机硬件的色彩与协议预览**：在预览阶段模拟 433、2.4G 与 BLE 的色阶量化及硬件闪烁行为，提前核对实际呈现效果，并支持本机校色与发包延迟补偿。
- **工程与演出包交付**：创作期维护易读、便于版本管理的 `.luma` 工程，同时支持导出 `.lumashow` 演出包（完整包内置关联媒体，轻量包仅记录媒体指纹并在播放端校验 SHA-256）。
- **兼容 1.x 旧工程**：支持将 1.x 的 10 通道 CSV 导入为 Legacy 底轨继续播放，在上层轨道叠加新的参数化片段，并可在需要兼容旧设备时重新导出 10CH CSV。

## 应用与平台能力

Studio 与 CLI 共享同一套 Rust 核心引擎（[`lumaflow-core`](crates/lumaflow-core) 与 [`lumaflow-runtime`](crates/lumaflow-runtime)）：

| 工具 | 主要功能 | 入口 |
| --- | --- | --- |
| **[Studio](apps/studio/README.md)** | 音视频校拍与结构分析、舞台布灯、参数化多轨编排与亮度曲线、硬件色阶预览、实时串口 / UDP 输出与打包导出 | Windows 安装版或便携包中的 `lumaflow-studio.exe` |
| **[CLI](#命令行与工程格式)** | 工程校验、原子批处理、单帧求值与协议编码、AI 协作及可信脚本控制 | Studio 安装版或便携包中的 `lumaflow.exe` |

> **当前发布范围**：本次 Alpha 预览提供 **Windows x64** 的 Studio 安装版与便携包（均含普通版与离线分析版）以及 `lumaflow` CLI；外接输出已支持 **UDP** 与 **桌面串口**。独立现场控台应用仍在开发中，暂未包含在本次预览发布中。

## 快速上手

### Windows x64 下载选择

第一次使用或准备去没有网络的现场，推荐 **Studio 完整离线安装版**。在 [Releases](https://github.com/ltyridium/LumaFlow/releases) 找到对应版本，按文件名后缀选择。

| 文件名后缀 | 包含内容与使用方法 |
| --- | --- |
| `Studio-…-windows-x64-offline-setup.exe` | 完整安装版，含 WebView2 离线安装程序、CLI、FFmpeg、FFprobe、Python 3.12、推理依赖及单模型、三模型识别所需的权重。安装后可直接离线分析 |
| `Studio-…-windows-x64-offline.zip` | 完整便携版，适合已安装 WebView2 的电脑。完整解压到较短的本地路径，运行 `lumaflow-studio.exe`，保留同级 `offline` 目录 |
| `Studio-…-windows-x64-setup.exe` | 普通安装版，适合编辑与预览。缺少 WebView2 时安装程序需要联网 |
| `Studio-…-windows-x64.zip` | 普通便携版，含 CLI，需要本机已有 WebView2 |
| `SHA256SUMS.txt` | 四个文件的 SHA-256 校验值 |

普通版的音频分析需要将 FFmpeg 和 FFprobe 加入 PATH。只需估计 BPM、首拍和段落时，基础分析就够用。想进一步识别主歌、副歌，可打开「文件 → 配置 All-In-One…」，选择「一键下载并部署」或「导入已有环境…」。[查看环境要求和导入步骤](apps/studio/ANALYSIS.md#本机-harmonix-曲式识别)。工程和演出包仅保存已应用的分析结果，不带模型环境。

### 试用示例工程

1. **启动 Studio**：在 [Releases](https://github.com/ltyridium/LumaFlow/releases) 下载带有 `v2` 标签的 Windows 附件并运行 `lumaflow-studio.exe`，或按下方[从源码运行](#从源码运行)。
2. **打开《流光协奏》示例**：选择「文件 → 打开工程」，载入 [`examples/2025-liuguang-official-replay.luma`](examples/2025-liuguang-official-replay.luma)。在曲目列表切换至 **`流光`** 后按空格即可预览灯效；本地存有官方回放（`BV1B4n4zGEuv`）时，通过「文件 → 导入音视频」关联原片即可同步画面观看。
3. **体验双时间基准**：打开默认示例 [`examples/demo_multisong.luma`](examples/demo_multisong.luma)，按 `Ctrl+Shift+S` 另存副本后修改第一首歌的 BPM。按拍编排的副歌会随新拍速自动缩放，按媒体毫秒定位的串场暖光则保持原位置不变（`Ctrl+Z` 撤销）。

<details>
<summary>查看常用快捷键与基本流程</summary>

- **编排自定义媒体**　新建工程 →「文件 → 导入音视频」→「文件 → 分析音乐结构」试听并应用歌曲与首拍（[音频分析说明](apps/studio/ANALYSIS.md)）→「视图 → 布局模式」配置灯具与分组 → 拖入效果片段，双击打开调制器，或用 `Alt` 双击色带添加亮度关键帧 →「视图 → 预览格式」核对硬件量化 →「硬件 → 输出设置」配置串口 / UDP 输出，或通过「文件 → 导出演出包」生成 `.lumashow`。

| 操作 | 快捷键 |
| --- | --- |
| 播放 / 暂停、逐帧微调、跳剪辑点 | `Space`、`←` / `→`、`↑` / `↓` |
| 选择、切分、删除片段 | `V`、`C`、`Delete` |
| 多选、复制、粘贴、克隆 | `Ctrl` / `Shift` 点选，`Ctrl+C` / `V` / `D` |
| 缩放时间轴、适配全场 | `Ctrl + 滚轮`、`F`（或拖动底部导航条） |
| 入点、出点、清除工作区 | `I`、`O`、`Ctrl+Shift+X` |
| 导入媒体、另存、设置 | `Ctrl+I`、`Ctrl+Shift+S`、`Ctrl+,` |

</details>

### 用 DSH 协作

已装 DSH（DeepSeek Harness）或其他可执行本机命令的助手，**无需先装 Skill**。Windows 安装包和便携包均附带 `lumaflow.exe`，助手可以自行读取内置说明并连续执行任务。

- **只处理文件**　把 CLI 的实际路径和需求发给 DSH 即可，无需打开 Studio。例如「用 `C:\LumaFlow\lumaflow.exe`，先运行 `guide`，再在当前目录新建一份 16 秒的浅蓝色呼吸灯工程，校验结果并告诉我文件名。」
- **边看边改**　在 Studio 打开工程，选择「文件 → AI 协作与脚本 → 开启并复制给 AI」。粘贴到 DSH 对话里，可直接附上「把第一个片段改成浅蓝色呼吸灯，保留原时长」。暂停播放且断开硬件输出时，修改直接出现在时间轴上。继续在同一对话里调整，可整批撤销，满意后自行保存。

[跟着示例改一次副歌，了解权限、可选 Skill 和排错方法](skills/lumaflow/README.md)

## 从旧版迁移

已有 LumaFlow 1.x 的 10 通道 CSV 工程时，建议先保留原表与媒体备份，再按以下步骤迁移：

1. 新建工程，选择「文件 → 导入 Legacy 10CH 轨道」（或使用 CLI `lumaflow import-csv`），将旧表原样导入为底轨（导入过程不会自动推断原曲 BPM）。
2. 新建普通灯光轨叠加需要改写或升级的段落。上层片段覆盖某通道时会自动清除该路原有的功能码；静音新增轨道即可对照原版效果。
3. 保存为 `.luma`。如需兼容旧版发射流程，可通过「文件 → 导出 10CH CSV」重新采样导出并核对通道映射。

## 命令行与工程格式

`.luma` 采用结构可读的参数化 JSON，配套的 `lumaflow` CLI 面向脚本自动化与 AI Agent 协作。无需启动桌面端，安装 Rust 后即可在终端完成工程校验、灯态求值与轻量包导出：

```powershell
cargo run --locked -p lumaflow-cli -- validate examples/2025-liuguang-official-replay.luma --json
cargo run --locked -p lumaflow-cli -- eval examples/2025-liuguang-official-replay.luma --time-ms 6675279
cargo run --locked -p lumaflow-cli -- export-show examples/2025-liuguang-official-replay.luma target/liuguang-replay.lumashow --mode lite --format rf433
```

第二条命令输出《流光》副歌高潮时刻的全场灯态：品红 `#FF66FF` 与三档硬件快闪（`FN 3`）。

在发布包目录运行 `.\lumaflow.exe guide` 可查看 [操作说明](skills/lumaflow/SKILL.md)，加 `--schema` 可查看 [参数参考](skills/lumaflow/references/cli-and-schema.md)。这两条命令无需开启 Studio。

<details>
<summary>查看 .luma / .lumashow 结构与 CLI 子命令速查</summary>

- **`.luma`（v2 参数化 JSON）**：包含 `songs`（首拍、拍号、变速节点、段落标记）、`fixtures`、`groups`、`presets` 与 `tracks`（普通片段支持 `music` 拍位或 `media` 毫秒，支持 `dimmer_envelope`、音频能量调制与 `locked` 锁定；`track.legacy` 保存原始 10CH 帧）。数据结构定义见 [`crates/lumaflow-core/src/model.rs`](crates/lumaflow-core/src/model.rs)。
- **`.lumashow`（v1 ZIP）**：包含 `manifest.json` 与 `project.luma`；`full` 模式打包关联媒体，`lite` 模式在播放端选择原文件并自动校验 SHA-256。
- **CLI 子命令**（源码运行可将 `lumaflow` 替换为 `cargo run -p lumaflow-cli --`）：
  - `catalog --json`（查询内置参数化效果与字段）、`init` / `inspect --json` / `read`
  - `analyze`（提取曲式与节拍候选，支持 `--allin1` / `--import`）、`energy`（提取音频低频能量用于 AM / FM 调制）
  - `apply show.luma changes.json --dry-run`（支持从标准输入 `-` 读取 `set` / `put` / `remove` / `stretch` 原子批处理，校验通过后写入）、`add-clip` / `update-clip` / `remove-clip`、`lock-clip`（加锁或解锁指定片段）
  - `validate --json` / `eval --json` / `encode`（`dmx128`、`dmx240`、`tlv-d8`、`rf433`、`ble-state`）
  - `import-csv` / `export-csv --dry-run` / `export-show`
- **连接运行中的 Studio**　从「文件 → AI 协作与脚本」复制本次会话的命令。`studio --session "<目录>" status` 返回 `mode`、工程名、播放和硬件输出状态。AI 协作支持 `read`、`analysis`、`apply <补丁> --dry-run` 和 `apply <补丁>`。需要由脚本保存或控制播放时选择「脚本控制」，切换工程后该权限仍有效。也可用环境变量 `LUMAFLOW_STUDIO` 指定目录。

</details>

## 从源码运行

Windows x64 环境需要 **Rust stable MSVC**、Visual Studio C++ 生成工具与 Windows SDK、**Node.js LTS** 以及 **WebView2**；使用音视频分析需额外将 FFmpeg / FFprobe 加入 PATH。

在仓库根目录双击 [Studio.cmd](Studio.cmd)，或在 PowerShell 中运行：

```powershell
.\Studio.cmd run     # 安装前端依赖、构建并启动 Studio
.\Studio.cmd dev     # 启动热更新开发模式
.\Studio.cmd test    # 运行前端、Rust 工作区与桌面会话测试
```

正式打包使用 PowerShell 7.4 及以上版本。安装前端依赖后，执行 `./scripts/package-windows.ps1 -StudioOnly -WithOffline` 可生成两种安装版和两种便携版。省略 `-WithOffline` 只生成普通版。[构建说明](apps/studio/README.md#正式打包)。

**Linux（本地构建）**：仓库提供 `Studio.sh` 与 `scripts/check-env.sh`，对标 Windows 脚本。两者在 `PATH` 未配置时自动从 `~/.cargo/bin` 等常见目录回退查找工具链，只读检测、不改动系统。

```bash
./scripts/check-env.sh          # 环境自检，--json 输出结构化结果
./Studio.sh build               # 构建 CLI 与桌面调试版
./Studio.sh run                 # 构建并启动
./Studio.sh test                # 前端 + Rust 工作区 + 桌面会话测试
```

构建后可用 `./Studio.sh install` 交互式安装：选择安装位置（常见位置或手动输入）、是否创建桌面菜单与快捷方式、是否写入 PATH，确认后执行；`./Studio.sh uninstall` 按清单回滚（加 `--all` 跳过确认）。安装器默认用户级、不静默 sudo、改动前备份 shell 配置。

Linux 需要 Rust stable、Node.js LTS 与 Tauri v2 的 WebKitGTK 系统库（自检脚本末尾列出各发行版安装命令）；核心 CLI 与工程求值仅需 Rust。UDP 输出与 Console 串口在 Linux 均可用，串口需 `libudev` 与 `dialout` 组权限。目前 Linux 仅提供本地构建脚本，不产出安装/离线发行包。详见 [Linux 构建说明](apps/studio/README.md#linux-构建)与[安装与卸载](apps/studio/README.md#安装与卸载)。

更多开发说明：[Studio 开发说明](apps/studio/README.md) · [音频分析与本地模型](apps/studio/ANALYSIS.md) · [参与贡献](CONTRIBUTING.md) · [安全报告](SECURITY.md)。

## 作者与许可

<img align="left" width="56" height="56" src="site/icon.png" alt="LumaFlow 图标">

**[Ltyridium](https://github.com/ltyridium)** · [作者 B 站](https://space.bilibili.com/38596041) · [洛天依官方空间](https://space.bilibili.com/36081646) · [2025《流光协奏》官方回放](https://www.bilibili.com/video/BV1B4n4zGEuv/)

V2 新编写的代码采用 **[MIT](LICENSE)** 许可；第三方依赖与展示素材说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

<br clear="left">

<p align="center">
  <sub>关注洛天依谢谢喵 qwq)</sub>
</p>
