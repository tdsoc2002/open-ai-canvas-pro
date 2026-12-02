# 内容数量配额放宽实施计划

- T-01（AC-01、AC-02、AC-03、DD-01、DD-02）
  - 依赖：需求、设计文档已完成。
  - 负责人：当前开发者。
  - 文件：`backend/internal/app/storage_quota.go`。
  - 工作：移除素材、画布和任务历史数量以及结构化、任务数据字节的业务阻断。
  - 完成条件：对应写入路径不再根据 `AssetCount`、`CanvasCount`、`TaskCount`、`StructuredDataMB` 或 `TaskDataGB` 返回配额错误。

- T-02（AC-06、DD-04）
  - 依赖：T-01。
  - 负责人：当前开发者。
  - 文件：`backend/internal/app/storage_quota_test.go`、`backend/internal/app/task_storage_admission_test.go`、`backend/internal/app/errors_test.go`、`backend/internal/handler/response_test.go`。
  - 工作：更新数量达到策略值的测试为允许写入，并保留字节上限失败测试。
  - 完成条件：专项测试明确覆盖数量放开和字节限制保留。

- T-03（AC-04、DD-05）
  - 依赖：T-01。
  - 负责人：当前开发者。
  - 文件：`web/src/pages/admin/settings/runtime-policy-settings-page.tsx`、`web/src/pages/admin/components/admin-user-detail-drawer.tsx`。
  - 工作：把数量字段说明改为监控参考值，保留现有字段、接口和用量展示结构。
  - 完成条件：管理端不再宣称达到数量值会阻断写入。

- T-05（AC-07、AC-08、DD-06、DD-07）
  - 依赖：T-01。
  - 负责人：当前开发者。
  - 文件：`backend/internal/platform/runtime_policy.go`、`backend/internal/app/upload_quota.go`、`backend/internal/repository/repository_storage_resources.go`、`backend/internal/handler/user_data.go`、生成资源与上游响应处理入口。
  - 工作：将业务上传、生成、每日上传和数据容量策略改为 0 表示关闭，移除业务层单文件阻断，保留系统级传输和临时文件预算。
  - 完成条件：业务配额关闭时普通上传、分片上传、远程导入和生成资源不返回配额错误。

- T-04（AC-01 至 AC-06）
  - 依赖：T-01 至 T-03。
  - 负责人：当前开发者。
  - 文件：本计划涉及的全部改动和完整差异。
  - 工作：重新读取需求、设计、计划、代码和差异，执行后端专项测试。
  - 完成条件：测试结果如实记录，未完成项明确列出。

## 实施状态

### 已完成

- [x] TODO-001 编写中文需求、设计和实施计划。
- [x] TODO-002 完成后端实现与测试，素材、画布和任务历史数量不再阻断写入，字节容量检查仍有效。
- [x] TODO-003 更新管理端说明和后端专题文档。
- [x] TODO-004 完成专项测试、类型检查、Lint 和差异复核。
- [x] TODO-005 移除结构化数据、任务数据、每日上传量和业务层单文件限制，保留系统级传输预算。
- [x] TODO-006 移除请求日志、Agent 历史和 MCP 数据的账号级存储阻断，保留并发和系统运行预算。

### 未完成

- 未完成：无

### TodoList（后续待办）

- TodoList：无
