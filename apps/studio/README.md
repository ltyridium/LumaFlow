# LumaFlow Studio

桌面编辑器采用 Tauri v2、Vue 3、TypeScript 与 Vite。工程由 Rust Runtime 常驻持有，界面通过 Tauri 控制播放、预览与发包。环境准备见 [根目录 README](../../README.md)。

## Linux 构建

Linux 下使用仓库根目录的 `Studio.sh`（对标 Windows 的 `Studio.cmd`），附带的 `scripts/check-env.sh` 做只读环境自检。两者都会在环境变量 `PATH` 未配置时，自动从 `~/.cargo/bin` 等常见目录回退查找工具链，不会改动系统设置。

```bash
./scripts/check-env.sh          # 自检；--json 输出结构化结果
./Studio.sh build               # 构建 CLI 与桌面调试版
./Studio.sh run                 # 构建并启动桌面应用
./Studio.sh dev                 # Tauri + Vite 热更新
./Studio.sh test                # 前端 + Rust 工作区 + 桌面会话测试
```

前置条件：Rust stable、Node.js LTS/npm，以及 Tauri v2 的 WebKitGTK 系统库。Debian/Ubuntu 与 Fedora 的一键安装命令由自检脚本末尾给出；核心 CLI 只需要 Rust，不依赖这些桌面库。

- **音频分析**：`analyze` 依赖 PATH 中的 `ffmpeg` / `ffprobe`；本地 All-In-One 曲式识别的可移植环境在 Linux 使用 `env/bin/python`，通过 `LUMAFLOW_ALLIN1_HOME` 指定。
- **硬件输出**：UDP 在 Linux 可用；串口已补全支持，需要 `libudev`（serialport 依赖）与 `dialout` 用户组权限，加入组后需重新登录。Console/FRB 通道在 Linux 同样可用。
- **未覆盖**：Windows 安装/离线包脚本（`scripts/*.ps1`）与 CI/release 工作流目前仍仅面向 Windows；Linux 提供本地构建脚本，暂不产出发行安装包。

### 安装与卸载

构建完成后可交互式安装：`./Studio.sh install`（等价于 `scripts/install.sh`）。脚本会依次询问：

1. **安装位置** — 提供 `~/.local/bin`（推荐，用户级）、`/usr/local/bin`、`~/.local/opt/lumaflow/bin`、`/opt/lumaflow/bin` 四个常见位置，或手动输入绝对路径（数据/图标目录可单独指定）。
2. **桌面菜单** — 是否创建 `.desktop` 项（用户级放 `~/.local/share/applications`，系统级放 `/usr/share/applications`）。
3. **桌面快捷方式** — 是否在桌面放置启动图标（读取 `xdg-user-dir DESKTOP`）。
4. **环境变量** — 若安装目录不在 PATH，是否写入当前用户 shell 配置（bash/zsh/fish，写入前备份为 `.lumaflow.bak`）。

修改前会打印完整安装计划并要求最终确认；只有选定目录不可写时才询问是否使用 sudo，绝不静默提权。安装会记录清单到 `~/.local/share/lumaflow/install-manifest`，可用 `./Studio.sh uninstall` 按清单逐项回滚（`--all` 跳过确认），并清理空目录。

## Windows 运行与调试

日常使用可直接双击 `apps/studio/src-tauri/target/desktop/debug/lumaflow-studio.exe`，不会弹出命令行窗口。构建和调试使用 `Studio.cmd`，以下命令均在仓库根目录执行。

| 用途 | 命令 | 结果 |
|---|---|---|
| 边改边看 | `.\Studio.cmd dev` | Vite 1420 端口和 Tauri 热更新窗口，终端保留编译与 Rust 错误 |
| 本地运行 | `.\Studio.cmd run` | 构建并启动内嵌资源的桌面版 |
| 编译调试版 | `.\Studio.cmd build` | 生成 `apps/studio/src-tauri/target/desktop/debug/lumaflow-studio.exe` 和符号文件 |
| 回归测试 | `.\Studio.cmd test` | Vitest 组件交互、Rust 工作区、Tauri 本机会话及 CLI 播放头往返测试 |

本机 `build` 和 `run` 会校验前端源码、配置、依赖锁文件、相关环境变量及 `dist` 内容。都未变化时复用上次成功的前端构建，仍由 Cargo 判断 Rust 是否需要重编。要强制重新检查和打包前端，在 `apps/studio` 运行 `npm.cmd run build`。正式打包与 CI 始终运行完整的前端构建。

热更新模式默认保留 Studio 的源码行号。需要查看 Rust 局部变量时，可用下面的 VS Code 桌面调试入口，或在当前 PowerShell 窗口设置 `$env:CARGO_PROFILE_DEV_DEBUG = "2"` 后再启动 `.\Studio.cmd dev`。更改调试级别后首次构建会重编相关依赖。

### VS Code

以仓库根目录为工作区，打开「运行和调试」。[launch.json](../../.vscode/launch.json) 提供三个入口，[tasks.json](../../.vscode/tasks.json) 提供独立的构建、开发、测试任务。

- **Vue 热更新**　启动开发窗口，在窗口中按 `Ctrl+Shift+I`，通过 Sources 调试 `src/components`、`src/stores/studio.ts` 和 `src/actions.ts`。不要另开一份 Vite 服务。
- **Windows 桌面调试 (Rust)**　安装 Microsoft C/C++ 扩展，按 F5 构建并启动。编译使用 MSVC 调试符号，运行时启用 `RUST_BACKTRACE=1`。在 `src-tauri/src/lib.rs` 的 `read_project` 下断点，用打开工程命令触发。播放命令可沿 `control` 跟进 Runtime。
- **附加到运行中的桌面进程**　选择 `lumaflow-studio.exe`。热更新模式编译 Rust 后可能重启进程，需要重新附加。断点会暂停发包线程，建议先断开实机输出。

### 直接使用 npm

```powershell
Set-Location apps/studio
npm.cmd ci                    # 首次安装或按锁文件重新安装
npm.cmd run tauri dev         # 启动桌面热更新
npm.cmd test                  # 只运行前端测试
npm.cmd run build             # 类型检查及 Vite 打包到 dist
npm.cmd run tauri build       # 仅构建桌面端，含 CLI 的发布包请用下方打包脚本
```

前端构建产物 `dist` 由 Tauri 加载。直接双击 `dist/index.html` 无法访问原生接口。安装包位于 `src-tauri/target/release/bundle`。Tauri 原生命令使用独立的 Cargo 清单，单跑仓库根目录的 `cargo test` 不编译桌面壳。

## 正式打包

在 Windows x64、PowerShell 7.4+ 的仓库根目录执行。需要 Rust MSVC、Visual Studio C++ 生成工具、Windows SDK 和 Node.js。构建离线版的电脑需要联网下载资源。

```powershell
npm.cmd ci --prefix apps/studio
./scripts/package-windows.ps1 -StudioOnly -WithOffline
```

输出位于 `target/distribution/<版本>/`。省略 `-WithOffline` 只生成普通版，添加 `-NoInstaller` 可跳过安装程序，使用 `-OutputDirectory` 可将测试包写到独立目录。两类 ZIP 与安装程序均在 Studio 同级提供 `lumaflow.exe`、`skills/lumaflow/` 教程和 Agent 操作说明。

完整离线版用独立的 Python 解释器和锁定的推理依赖构建。脚本按清单下载并校验模型及 FFmpeg，再把 ZIP 解压到不同路径，隔离本机 PATH 与模型设置，实际运行三模型曲式识别。完整安装版额外内置 WebView2 离线安装程序。开发机已有的虚拟环境、曲目缓存和个人媒体都不会进入发行包。

[Windows 发布工作流](../../.github/workflows/release.yml) 在手动运行时上传构建附件，推送版本标签时还会校验 SHA-256 并创建 GitHub Release 草稿。附件列表见[下载选择](../../README.md#windows-x64-下载选择)。

## 常用入口

- 选择「文件 → 工程属性」，可在右侧修改工程名称和多行备注。备注可填写工程说明或参考视频链接，随 `.luma` 保存并包含在导出的演出包中。视频链接仅供参考，同步播放仍需导入本地媒体。
- 文件菜单提供最近工程、保存、另存为、从磁盘重新载入、媒体导入、[音乐结构分析](ANALYSIS.md)、Legacy 10CH 和演出包导出。播放、连接输出或外部修改涉及锁定片段时阻止自动重载，有本地修改时要求确认。
- 「视图 → 操作历史」可回到某次操作之前，点击灰色步骤可重做至该步。
- 「帮助 → 运行日志」可筛选警告或错误、搜索记录并复制当前结果。也可从错误提示直接打开日志。
- 「文件 → AI 协作与脚本」默认关闭。选「开启并复制给 AI」可[把指令发给 DSH](../../skills/lumaflow/README.md)，通过同一 CLI 直接修改时间轴。选「脚本控制」还允许可信脚本保存和控制播放。两种会话互斥。开发时 `Studio.cmd` 会构建 CLI，直接运行 `npm.cmd run tauri dev` 时请先在仓库根目录执行 `cargo build --locked -p lumaflow-cli`。
- 「文件 → 设置」默认 `Ctrl+,`，可保存快捷键、语言、启动项与编辑偏好。最近记录和设置在对应 WebView 本地存储中，开发地址与打包应用的设置可分开保存。
- 「视图 → 监视器」可切换通道预览、灯具名称和参考音频静音。「视图 → 预览格式」可选择 RGB888 或设备格式。
- 「设置 → 硬件输出」可通过右下角的状态按钮、「硬件 → 输出设置」或 `Ctrl+H` 直达。这里可以配置串口、UDP 和 LED 色彩校准。硬件设置自动保存在本机，只有点击「开启输出」才开始发送。UDP 发送状态不代表设备已收到数据。
- 声光补偿支持输入 −1000 到 1000 之间的整数毫秒。正值提前，负值延后。按 Enter 或移开焦点确认，按 Esc 放弃当前输入，也可拖动滑块立即调节。
- 多轨与 Legacy 10CH 的离线回放比对可通过 `lumaflow-cli validate / eval` 以及 `.\Studio.cmd test` 验证。
- 时间轴使用 `V` 选择、`C` 切分、`Delete` 删除、空格播放暂停。拖动片段主体可以跨轨移动，拖动左右边缘可以裁剪。
- 用 `Ctrl+X` 剪切或 `Ctrl+C` 复制。单击目标轨道名后按 `Ctrl+V` 粘贴到播放头，或在目标轨道上右键选择「粘贴到此处」。预览时不允许拖动灯位。完整快捷键与上手步骤见 [快速上手](../../README.md#快速上手)。
