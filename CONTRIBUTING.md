# 参与 LumaFlow

欢迎带上一个能复现问题的小工程。建议从 [内置示例](examples/demo_multisong.luma) 改起，写明操作系统、应用版本、时间码、目标灯区、期望颜色与实际结果。请先移除媒体路径、设备地址和个人信息。敏感问题见 [安全报告](SECURITY.md)。

## 提交变更

1. 从目标分支更新代码并建立独立分支。环境要求与启动命令见 [从源码运行](README.md#从源码运行)。
2. 保持改动集中。修改求值、时间换算或文件格式时，为边界时间补测试，并同步更新 [命令行与工程格式](README.md#命令行与工程格式) 说明。需要修改依赖时一起提交相应锁文件。
3. 按下表验证受影响的模块。UI 改动附上使用公开示例的截图。PR 中说明实际运行的平台，区分离线、回环和实机结果。

| 涉及范围 | 建议运行 |
| --- | --- |
| 引擎与命令行 | `cargo test --workspace --locked` |
| Studio | `.\Studio.cmd test` 和 `.\Studio.cmd build` |
| 示例或网页 | `cargo run --locked -p lumaflow-core --example homepage -- --check`、`node --check site/cues.js` 与 `node --check site/player.js` |
| 版本或分发 | `./scripts/check-version.ps1` 与 `./scripts/package-windows.ps1` |

提交前查看 `git status --short` 与 `git diff --cached --stat`。请勿提交个人场次、第三方歌曲、授权信息、模型权重或本机打包结果。新增外部资源时请注明来源及许可。
