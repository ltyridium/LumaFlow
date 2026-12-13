# LumaFlow V2 · 资源来源与许可

V2 新编写的代码采用 [MIT](LICENSE)。原有版本、沿用的图标及外部组件保留各自的许可。



## 依赖、示例与展示素材

Rust 与 JavaScript 依赖和随包的原生库各自适用上游许可。依赖版本见源码中的 `Cargo.lock` 和 `package-lock.json`。

Studio 完整离线版附带独立 FFmpeg 和 FFprobe 程序，许可、对应源码与构建说明位于 `offline/LICENSES/FFmpeg/`。Harmonix 与 Spleeter 权重的[来源和许可](LICENSES/allin1/README.md)随包放在 `offline/LICENSES/allin1/`。权重清单和 Python 依赖版本见 `offline/allin1/`。Python 发行说明与各库许可保存在 `env/LICENSE.txt` 和 `env/Lib/site-packages/` 下。Microsoft Visual C++ 运行库和 WebView2 适用 Microsoft 的相应条款。

仓库在 `examples/` 中随附了脱敏后的 2025《流光协奏》官方回放灯光编排示例（`2025-liuguang-official-replay.luma`）以及用于自动化测试的最小多歌曲示例（`demo_multisong.luma`）。**上述示例仅包含灯光时间码与效果数据，已剥离所有本机媒体路径；仓库不分发任何演唱会官方音视频、原始完整参考 CSV 或模型权重。** 导出完整 `.lumashow` 演出包前，请确认你有权分享所关联的媒体文件。

项目主页与 README 中用于展示音画灯光同步效果的《流光协奏》舞台定帧画面（`site/light-me-up-stage.webp` 及 Studio 界面预览中的视频帧）截取自 B 站公开官方回放（`BV1B4n4zGEuv`），仅用于非商业性质的开源项目功能说明。相关演出影像、舞台视觉与角色版权均归原权利人所有；如涉及授权或下架需求，请联系维护者及时移除。
