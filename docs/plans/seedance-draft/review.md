# Seedance 2.5 视频样片模式评审

## 评审结论

通过专项验证。

## 已核对

- 样片选项只由视频模型选择器提供，并保存为当前视频节点字段。
- 首次请求固定 480p Draft，第二次请求使用原上游任务 ID升级到 1080p。
- 短剧文件已恢复原有审阅语义，不再读取 `videoDraftMode`。
- 协议层仍覆盖 Draft、Upgrade 和禁止重复字段。

## 未解决事项

- 未使用有效火山 API Key执行真实线上调用。
- `bun run typecheck`、`bun run build`、Go 包编译和 Seedance 协议专项测试均已通过。
