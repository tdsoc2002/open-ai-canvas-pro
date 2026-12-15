# 火山 MediaKit 视频画质增强工具

火山 MediaKit 声明式插件接收已有视频，输出画质增强后的视频。四个版本可共用一个系统渠道和 MediaKit API Key，各自配置价格档。

后端从生成的 `volcengine-mediakit.yingce-plugin` 包加载，不依赖系统内置 `host:` 适配器。

所有 provider 声明 `kind: "processing"`，从画布视频节点的「高清」弹窗选择。

| 版本 | Provider | 目标分辨率 |
| --- | --- | --- |
| 大模型版 | `volcengine-mediakit-enhance-video` | 720p、1080p、2K、4K |
| 极速版 | `volcengine-mediakit-enhance-video-fast` | 720p、1080p、2K、4K |
| 标准版 | `volcengine-mediakit-enhance-video-standard` | 720p、1080p、2K、4K、6K、8K |
| 专业版 | `volcengine-mediakit-enhance-video-professional` | 720p、1080p、2K、4K、6K、8K |

完整接口见 [docs/interface.md](docs/interface.md)。
