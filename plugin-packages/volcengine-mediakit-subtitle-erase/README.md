# 火山 MediaKit 字幕擦除

启用插件后，在已有火山 MediaKit 系统渠道中添加视频模型，按各自价格配置协议。模型沿用该渠道的 API Key、素材发送方式和用户组权限。

- 「去字幕 → 智能去字幕」使用 `volcengine-mediakit-erase-video-subtitle`，自动检测整段视频内嵌的硬字幕。
- 「去字幕 → 框选去字幕」使用 `volcengine-mediakit-erase-video-subtitle-pro`，在整段视频中擦除用户选定区域内识别出的文字。

确认后生成新的 MP4 视频节点并连接原视频。

完整接口见 [接口说明](docs/interface.md)。
