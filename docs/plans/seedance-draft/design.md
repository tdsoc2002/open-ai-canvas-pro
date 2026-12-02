# Seedance 2.5 视频样片模式设计

## 设计边界

样片模式通过视频节点的 `videoDraftMode` 元数据保存。模型菜单为同一渠道模型提供普通选项和虚拟的“Seedance 2.5（样片模式）”选项，二者使用相同的真实模型 ID和计费配置。

## 请求流程

```text
样片第一次请求：providerOptions.volcengine-ark-seedance-25.draft=true，resolution=480p
样片升级请求：providerOptions.volcengine-ark-seedance-25.draft_task_id=<上游任务 ID>，resolution=1080p
```

两次请求复用现有画布任务和协议宿主。第一次任务成功回执中的 `providerRequestId` 只在内存中传给第二次任务，升级请求不重新上传参考素材。

## 状态与失败

节点先显示 480p 结果并进入“正在生成 1080p 正式视频”状态。升级任务失败时沿用现有任务错误和重试入口，节点不会把 Draft 误标为正式 1080p。

## 设计决策

- DD-01：样片模式放在视频模型选择器中，避免污染短剧领域设置。
- DD-02：只识别 `doubao-seedance-2-5-260628`，其他 Seedance 型号不显示该模式。
- DD-03：协议 manifest负责根据 `draft_task_id`省略官方要求自动复用的字段，画布层只负责两次任务编排。
