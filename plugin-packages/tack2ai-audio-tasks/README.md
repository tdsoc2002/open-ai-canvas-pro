# 源点动力 TD 异步音频

通过系统渠道调用 td.audio.v1 的 audio_generation 模式。按目录配置完整上游型号、格式、语速和参考素材上限。

后端从生成的 `tack2ai-audio-tasks.yingce-plugin` 包加载，不依赖系统内置 `host:` 适配器。

完整接口见 [docs/interface.md](docs/interface.md)。
