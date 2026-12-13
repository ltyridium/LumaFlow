# 用 DSH 编排 LumaFlow 灯光

**一个 `lumaflow.exe` 就能开始，不用先装 Skill、MCP 或 Studio 插件。** DSH（DeepSeek Harness）负责理解需求，CLI 负责读写工程和校验灯效。DSH 需要已配置可用的模型，并能在本机执行 [PowerShell 命令](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/shell/tool-pwsh/README.md)。也可以使用具备同等能力的其他助手。

| 你现在想做什么 | 最短路径 |
| --- | --- |
| 让 AI 新建工程、批量修改磁盘上的 `.luma` 副本 | 直接把 CLI 路径和任务交给 DSH，Studio 可以不开 |
| 在当前时间轴上边看边改，包括未保存内容 | 在 Studio 开启一次协作，把指令粘贴到 DSH，接着在同一对话里连续下达任务 |
| 让自己的脚本保存工程、控制播放、亮度或黑场 | 仅对可信脚本使用「脚本控制」。普通 AI 编排用不到这些权限 |

## 只用 CLI 处理文件

找到 Windows 安装或解压目录下的 `lumaflow.exe`。在 DSH 中打开一个可写的本机工作目录。把下面这段发给它，替换成你的实际程序路径。

> 使用 `C:\LumaFlow\lumaflow.exe`。先运行 `guide` 了解用法，按需运行 `guide --schema`。在当前目录新建 `first.luma`，从第 0 秒开始做 16 秒浅蓝色呼吸灯，覆盖全部灯具。用 CLI 检查工程和 0 秒、2 秒的灯态，告诉我结果。如果同名文件已经存在，换个文件名。

接着可以直接说「把前 8 秒改成暖白色，后 8 秒不变」。打开生成的 `.luma` 就能在 Studio 预览。对已有作品建议指定一个副本。文件模式会直接写磁盘，不能读到窗口里尚未保存的内容。避免让两个工具同时写同一个文件。

## 跟着 Studio 的示例改一次副歌

1. **打开工程。** 可以用内置示例 `Multi-Song Live Demo`。暂停播放，保持右下角「仅预览」。
2. **复制一次。** 在「文件 → AI 协作与脚本」选择「开启并复制给 AI」。指令里已有 CLI 的绝对路径和这个窗口的会话目录，不用配置 PATH 或自己打开终端。
3. **在 DSH 里说需求。** 在本机可写工作目录里新建对话，粘贴指令，可在同一条消息末尾加上下面的任务。只发送指令时，助手先报告工程名、播放和硬件状态。

   > 把 Song A 第 33 小节开始的 chorus_a 改为浅蓝色呼吸灯，每 4 拍呼吸一次。保留原起点、时长和目标。改好后告诉我从哪里试听。

4. **边看边改。** DSH 按指令读取工程、预演、执行并验证。结果直接出现在时间轴上。关掉面板，从 **01:04** 播放到 **01:20**，可以看完这 8 小节。暂停后继续在同一对话说「呼吸再慢一倍」。每次批量编辑可以用 `Ctrl+Z` 撤销，不自动保存。满意时用 `Ctrl+S` 保存，示例可用 `Ctrl+Shift+S` 另存。
5. **用完关闭。** 点底部「AI 协作已开启」返回面板，选择「结束协作」。换工程或关闭窗口也会结束 AI 会话，重新开启后请使用新指令。仅关闭面板不影响协作。

明确要求修改时，助手可以连续运行命令。只想听建议就说「只分析，先别改」。`--dry-run` 是不写入的预演，是否继续由对话任务决定。DSH 自己的命令权限提示仍按本机配置生效。

## CLI 实际做了什么

不需要用户逐条执行。下表用于核对助手的行为，假设 `lumaflow` 代表同一个可执行文件的完整路径。

| 目的 | 只处理文件 | 当前 Studio 窗口 |
| --- | --- | --- |
| 查看用法和参数 | `lumaflow guide`、`lumaflow guide --schema`、`lumaflow catalog --json` | 相同，不带会话参数 |
| 读取 | `lumaflow inspect show.luma --json` | `lumaflow studio --session "<目录>" status`，再把末尾的 `status` 换成 `read` |
| 预演 | `lumaflow apply show.luma patch.json --dry-run` | `lumaflow studio --session "<目录>" apply patch.json --dry-run` |
| 修改 | 去掉 `--dry-run`，校验通过后写入指定文件 | 去掉 `--dry-run`，校验通过后直接更新当前工程，可撤销 |
| 验证 | `validate`、`eval` | 重新 `read` 核对改动，再在 Studio 预览 |

**权限范围**　AI 会话支持 `status`、`read`、`analysis` 和 `apply`。实际写入需暂停播放并断开硬件输出。脚本控制还允许直接保存、播放、调亮度和黑场，切换工程后仍有效，直到停用或关闭窗口。两种会话不能同时开启。

Studio 通过本机会话目录收发请求，不自动启动 DSH 或代发消息。能访问目录的本机程序可以读取未保存内容和媒体路径。助手可能把命令输出发送给所选模型，请只使用可信助手。Studio 的会话权限不改变助手原有的本地文件与网络权限。

## 什么时候才需要安装 Skill

`guide` 和 `guide --schema` 已内置 [Skill 操作说明](SKILL.md) 与 [工程格式参考](references/cli-and-schema.md)。即使只复制出 CLI，也能读取这两份说明。需要让 DSH 自动发现这套说明时，才考虑把随包的整个 `skills/lumaflow` 文件夹复制到下列位置之一，保留 `references` 子目录。

- 当前项目使用 `<项目根目录>\.dsh\skills\lumaflow\SKILL.md`。有 Git 仓库时取最近的仓库根目录，否则使用当前工作目录。
- 多个项目共用时，默认可放在 `%USERPROFILE%\.agents\skills\lumaflow\SKILL.md`。自定义配置以 [DSH 的 Skill 发现规则](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/skill/skill-filesystem/README.md) 为准。

安装 Skill 不会开启 Studio 会话，也不会授予任何额外权限。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 只有「脚本控制」、缺少 `guide` 或找不到 `lumaflow.exe` | 使用含 AI 协作的同一版本 Studio 和 CLI。完整解压，检查两个程序是否同级。源码运行可在仓库根目录执行 `cargo build --locked -p lumaflow-cli` |
| DSH 只回复文字，或报告权限不足 | 确认它能执行本机命令。即便只查询状态，也要能运行指定程序，在本次会话目录里收发临时文件。按提示核实权限 |
| `connected: false` | 这个字段只表示硬件输出未连接。能返回正确工程名就说明通信成功 |
| 会话无应答或工程名不对 | 在目标窗口重新开启并复制。展开「查看指令与手动检查命令」，用「复制命令」在本机 PowerShell 测试。手动成功而 DSH 失败时，检查 DSH 的执行环境和权限 |
| 没有分析结果 | `analysis` 只读取已有分析。可使用工程标记、时间码或拍位，必要时再运行 Studio 的音乐结构分析 |
| 修改没有出现 | 核对工程名与 `mode: "ai"`，确认仅预演还是已经执行。检查播放、硬件连接和片段锁定状态。修改冲突时让助手重新读取当前工程 |
