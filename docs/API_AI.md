# OSSshelf AI API 文档（v3.2，Cloudflare Agents SDK）

> 更新日期：2026-12-01。能力说明见 [AI_FEATURES.md](AI_FEATURES.md)。
> 运行时：`OSSShelfAgent`（Durable Object）+ AI SDK `streamText`。
> HTTP 接口只负责会话/记忆管理、模型配置、索引任务与用量查询；对话本体走 `/agents/*` WebSocket。

## 鉴权

除健康检查外，所有接口都需要登录态（Bearer JWT 或 API Key）。AI 相关写操作接口额外经过 `aiRateLimit`：

- 日 Token 配额：`ai.quota.daily_tokens`
- 日请求配额：`ai.quota.daily_requests`
- 每分钟请求上限：`ai.rate.requests_per_minute`

超限返回 `429`，`error.code` 为 `AI_RATE_LIMIT` 或 `AI_QUOTA_EXCEEDED`。

> 2026-11-26 起，`/api/ai/*`、`/api/ai-chat/*`、`/api/ai-config/*`、`/api/ai/usage` 全部拒绝 API Key 身份（403 `A001`），只允许登录 JWT。原因是这些端点可读写用户文件并产生模型费用，API Key scope 尚未覆盖工具级权限。

## 生效配置（非管理员）

`GET /api/ai-config/effective` 返回前端行为所需的非敏感配置，未登录不可读：

```json
{
  "ui": { "connectTimeoutMs": 10000, "identityWaitMs": 9000, "maxQueryLength": 15000, "suggestions": [], "capabilityTags": [] },
  "agent": { "ticketTtlMs": 600000, "streamStallTimeoutMs": 120000, "maxContextFiles": 5, "maxToolDefinitions": 40, "contextTopK": 5 }
}
```

## 任务编排（2026-11-26 新增）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/ai-chat/sessions/:sessionId/run` | 当前会话进行中的任务（`run + steps`），无则 `data: null` |
| GET | `/api/ai-chat/runs/:runId` | 任务详情（校验归属） |
| GET | `/api/ai-chat/runs/:runId/events` | 任务事件流（approval/retry/dead_letter/tool_*） |
| POST | `/api/ai-chat/runs/:runId/resume` | 把 running/awaiting_approval 步骤退回 pending，返回 `resumeMessage` |

续跑流程：前端调 `resume` → 把 `resumeMessage` 作为普通用户消息发给 Agent → Agent 从 system 中的「当前任务状态」继续，不重放历史工具调用。

## 上传资产解析（2026-11-26 新增）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/ai-chat/assets` | 登记文件的解析策略并排队；body `{ fileId, policy?: { steps?: ['index'｜'summary'｜'tags'], ocr?: boolean } }` |
| GET | `/api/ai-chat/assets/:fileId` | 读取解析状态；状态按 `ai_tasks` 实际结果重算并回写 |
| POST | `/api/ai-chat/assets/:fileId/retry` | 只重试 failed/cancelled 的步骤，成功步骤不重复排队 |

返回结构：

```json
{
  "fileId": "uuid",
  "status": "pending | processing | ready | partial | failed",
  "policy": { "steps": ["index", "summary"], "ocr": false },
  "steps": [{ "step": "index", "taskId": "uuid", "status": "completed", "error": null }],
  "attempts": 1,
  "ocrSupported": false,
  "error": null,
  "updatedAt": "2026-11-26T00:00:00.000Z"
}
```

约束：

- 文件必须属于当前用户且未删除；文件夹返回 `AI_NOT_SUPPORTED_FOR_FILE`，超上限返回 `AI_FILE_TOO_LARGE`。
- 队列未配置时返回 `AI_SERVICE_UNAVAILABLE`；重试次数达到 `ai.ingest.max_attempts` 后同样拒绝。
- `status` 是派生值：`ai_tasks` 全部 completed → `ready`；部分完成 → `partial`；全部失败 → `failed`；仍有 running/pending → `processing`。
- `ocr` 目前只记录意图，上传解析不会自动触发 OCR（响应 `ocrSupported: false`）；需要 OCR 时由用户在文件详情手动触发 `POST /api/ai/ocr/:fileId`。页码/行号锚点仍未实现。
- 该接口不参与对话计费（`aiRateLimit({ estimatedTokens: 0 })`），实际消耗发生在任务队列执行时。

## 环境依赖

| 绑定 / 变量                                                                             | 必需           | 说明                                                 |
| --------------------------------------------------------------------------------------- | -------------- | ---------------------------------------------------- |
| `AI`                                                                                    | 是             | Workers AI 推理与小规模 embedding                    |
| `VECTORIZE`                                                                             | 是             | 文件/记忆向量索引                                    |
| `AI_TASKS_QUEUE`                                                                        | 是（批量任务） | 一键索引/摘要/标签的队列                             |
| `OSSShelfAgent`                                                                         | 是             | 对话 Durable Object                                  |
| `CF_ACCOUNT_ID` / `CF_API_TOKEN`                                                        | 可选           | 实时拉取 Workers AI 模型目录（权限 Workers AI Read） |
| `ai_usage_events` / `file_chunks` / `ai_task_items` / `ai_feature_config` / `files_fts` | 是             | 由 `110_ai_agents.sql` 创建基础表；`files.ocr_text` / `files.transcript_text` 见 128，FTS v2 与任务表见 122/123/124          |

---

# 对话（WebSocket）

## POST /api/ai-chat/ws-ticket

换取连接 `/agents/OSSShelfAgent/{userId}:{sessionId}` 的短期票据。

```json
{ "sessionId": "uuid" }
```

返回：

```json
{
  "success": true,
  "data": {
    "ticket": "…",
    "agent": "OSSShelfAgent",
    "name": "userId:sessionId",
    "expiresIn": 7200
  }
}
```

连接后由 Agent 处理消息、工具审批与流式输出，HTTP 层不再提供 SSE/`chat` 接口。

## GET /api/ai-chat/sessions

返回当前用户最近 50 个会话，附带 `messageCount`、`totalTokensUsed`、`lastToolCallCount`。

- `totalTokensUsed`：`ai_usage_events` 聚合与会话行累计取大值（会话行含中断时按估算回写的部分）。
- `lastToolCallCount`：三处取大——`ai_usage_events` 聚合、会话行、`ai_chat_messages.tool_calls` JSON 累计条数（历史会话缺 usage 行时靠这条兜底）。

## POST /api/ai-chat/sessions

```json
{ "id": "uuid（可选，前端预生成）", "title": "新对话", "modelId": "模型记录ID（可选）" }
```

## PUT /api/ai-chat/sessions/:sessionId

`title` 与 `modelId` 至少给一个；`modelId` 必须是当前用户名下的 `ai_models.id`，否则 404。

```json
{ "title": "新标题", "modelId": "模型记录ID" }
```

## POST /api/ai-chat/sessions/:sessionId/title

用前几轮对话自动生成 8-16 字标题；失败时返回原标题，不会覆盖。

## GET /api/ai-chat/sessions/:sessionId/export

导出该会话为 Markdown（`text/markdown` 附件），内容来自 D1 审计镜像。

## DELETE /api/ai-chat/sessions

清空当前用户全部会话：逐个重置 DO 内对话，删除 `ai_chat_messages` / `ai_memories` / `ai_chat_sessions`；`ai_usage_events` 保留（计费口径）。

```json
{ "deleted": 12 }
```

## DELETE /api/ai-chat/sessions/:sessionId

删除单个会话（同样会重置对应 DO）。

## GET /api/ai-chat/memories

查询参数：`type`（`operation` / `preference` / `path` / `file_ref`）、`limit`、`offset`。

## POST /api/ai-chat/memories/batch-delete

```json
{ "ids": ["memoryId"] }
```

最多 200 条，同时删除 `mem_*` 向量。

## DELETE /api/ai-chat/memories

清空当前用户全部记忆（含向量）。

## DELETE /api/ai-chat/memories/:id

删除单条记忆（含向量）。

---

# 模型与提供商（/api/ai-config）

## GET /models

查询参数：`capability`（`chat` / `vision` / `embedding` / `function_calling` / `completion`）、`providerId`。

返回模型元数据（上下文、最大输出、价格、输入模态、能力）和 `hasApiKey`；不返回任何密钥。

## POST /models

```json
{
  "name": "显示名（可选，默认取供应商元数据）",
  "provider": "workers_ai（内置模型）",
  "providerId": "供应商连接 ID（外部模型必填）",
  "modelId": "模型 ID",
  "capabilities": ["chat", "vision"],
  "temperature": 0.7,
  "isActive": true
}
```

外部模型必须提供 `providerId`；Endpoint / API Key 由供应商连接维护，不再写在模型上。能力、上下文、价格和输入模态会从 models.dev 快照自动带出，可用请求字段覆盖。

## PUT /models/:modelId

字段同创建接口，全部可选。修改 `providerId` 或 `modelId` 时会重新解析供应商协议和元数据。

## DELETE /models/:modelId

## POST /models/:modelId/activate

将该模型设为当前激活模型（同一用户仅一个激活模型）。

## 供应商（/api/ai-config/providers）

| 方法   | 路径                         | 说明                                                                                   |
| ------ | ---------------------------- | -------------------------------------------------------------------------------------- |
| GET    | `/providers`                 | 返回 `{ presets, connections }`：预设目录 + 用户连接（不含密钥，只含 `hasApiKey`）     |
| POST   | `/providers`                 | 创建连接：`{ presetId?, name?, protocol, apiEndpoint, apiKey?, headers?, isDefault? }` |
| PUT    | `/providers/:id`             | 更新名称/BaseURL/Key/请求头/启停；`apiKey` 留空不变，`clearApiKey=true` 清除           |
| DELETE | `/providers/:id`             | 有模型引用时返回 409；`?cascade=1` 同时删除模型                                        |
| POST   | `/providers/:id/set-default` | 设为默认供应商                                                                         |
| POST   | `/providers/:id/test`        | 拉 `/models` 验证 Key，返回 `{ valid, latencyMs, modelCount, error? }`                 |
| POST   | `/providers/:id/discover`    | 拉取供应商模型并合并 models.dev 元数据，写入缓存                                       |
| GET    | `/providers/:id/models`      | 返回缓存模型 + `added` 标记；缓存为空时自动 discover                                   |
| POST   | `/providers/:id/models`      | `{ modelIds: string[] }` 批量导入，已存在自动跳过                                      |

`GET /ai-providers` 保留为仅返回用户连接的兼容别名。

## models.dev 运行时快照

| 方法   | 路径                | 说明                                                                                      |
| ------ | ------------------- | ----------------------------------------------------------------------------------------- |
| GET    | `/catalog-status`   | 返回当前使用运行时快照还是内置快照，以及供应商/模型数量、拉取时间                         |
| POST   | `/catalog-sync`     | 拉取 `https://models.dev/api.json`，存 D1 `ai_catalog_snapshot`，后续模型元数据优先使用它 |
| DELETE | `/catalog-snapshot` | 删除运行时快照，回退到代码内置快照                                                        |

运行时快照只影响之后「获取模型列表」或新建模型时的元数据；已有模型不会自动改写。表不存在（迁移 113 未执行）时自动回退内置快照。

## GET /workers-ai/models?refresh=1

Workers AI 模型目录。

```json
{
  "source": "live | fallback",
  "configured": true,
  "fetchedAt": "ISO 时间",
  "error": "同步失败原因（可选）",
  "missing": ["CF_ACCOUNT_ID", "CF_API_TOKEN"],
  "models": [
    {
      "id": "@cf/…",
      "name": "模型名",
      "description": "描述",
      "task": "Text Generation",
      "capabilities": ["chat"],
      "properties": [{ "key": "context_window", "value": "8192" }],
      "pricing": "可选，官方返回 price/pricing 字段时展示",
      "beta": false,
      "deprecated": false
    }
  ]
}
```

- 配置 `CF_ACCOUNT_ID` + `CF_API_TOKEN`（Worker 运行时变量）时为 `live`，缓存 6 小时，`refresh=1` 强制刷新。
- 分页按 `result_info` 读取，`per_page=50`、最多 20 页，并按模型 ID 去重，避免服务端裁剪 `per_page` 导致截断。
- 全量保留官方目录中的可调用模型：对话 / 视觉 / 向量 / 生图 / 语音 / 翻译 / 重排等都会返回，`capabilities` 只做展示与筛选；当前运行时只消费 `chat` / `vision` / `embedding`，其余模型不能快速启用。Cloudflare 默认不返回已弃用模型（`include_deprecated=false`），实验/Beta 模型会保留。
- 只接受 `@cf/<author>/<model>`、`<author>/<model>`、`dynamic/<route>` 三种可调用 ID；UUID 等内部 ID 会被过滤，避免启用后运行时报错。
- 未配置或同步失败时为 `fallback`（内置兜底清单）；`configured/error/missing` 用于前端提示，`missing` 明确列出未注入的变量名。

## GET /status

返回当前激活模型、模型总数、队列是否配置、Workers AI 是否可用。

## GET /feature-config / PUT /feature-config

功能级模型（摘要 / 图片描述 / 图片标签 / 智能重命名 / 图片 OCR）：

```json
{
  "summary": "模型记录ID或 @cf/…",
  "imageCaption": "模型记录ID或 @cf/…",
  "imageTag": "模型记录ID或 @cf/…",
  "rename": "模型记录ID或 @cf/…",
  "ocr": "模型记录ID或 @cf/…"
}
```

`ocr` 留空时依次回退图片描述模型、`ai.default_model.vision`；保存视觉类模型前会做一次真实图片探测。

## POST /test

```json
{ "modelId": "模型记录ID" }
```

或临时配置：

```json
{ "provider": "workers_ai | openai_compatible", "modelId": "…", "apiEndpoint": "…", "apiKey": "…" }
```

## GET /system-config

读取全部系统配置；首次调用会初始化默认值，并清理注册表之外的历史配置键。

## PUT /system-config/:key

```json
{ "value": "任意类型，按配置项 valueType 解析" }
```

## POST /system-config/:key/reset

重置为默认值。

## POST /models/probe-batch

批量探测模型可用性与延迟（不做质量评分）。

```json
{ "modelIds": ["模型记录ID"], "repeats": 2 }
```

`modelIds` 最多 `ai.probe.max_models_per_run` 个；`repeats` 受 `ai.probe.repeats` 约束。返回 `{ runId }`，实际执行走 `AI_TASKS_QUEUE`（`type: 'model_probe'`），文本模型测 TTFT，视觉模型只测总延迟。

## GET /models/probe-runs/:runId

返回探测状态与聚合结果：每模型成功率、TTFT p50/p95、总延迟 p50/p95、错误信息。只能查询本人创建的批次。

## GET /models/rankings

返回外部免费榜单快照的匹配结果。运行时优先读取 D1 中管理员导入的榜单，表不存在或未导入时回退内置空快照，不伪造分数。模型匹配保守精确，避免 `gpt-4o` 错配 `gpt-4o-mini`；关闭 `ai.ranking.enabled` 时 `entries` 为空。

```json
{
  "enabled": true,
  "origin": "runtime | bundled",
  "source": "lmarena",
  "asOf": "2026-12-01",
  "fetchedAt": "ISO 时间或 null",
  "entryCount": 120,
  "matches": [{ "modelRowId": "…", "modelId": "gpt-4o", "modelName": "GPT-4o", "ranking": { "modelKey": "gpt-4o", "score": 1300, "rank": 1 } }]
}
```

## GET /models/rankings/status

返回榜单快照状态：`enabled / origin / source / asOf / fetchedAt / entryCount`。`origin=runtime` 表示已通过设置页导入。

## POST /models/rankings/import

管理员接口。导入前端解析后的榜单数组：

```json
{
  "entries": [{ "model": "gpt-4o", "score": 1300, "rank": 1 }],
  "source": "lmarena",
  "asOf": "2026-12-01"
}
```

支持 `model / model_key / modelKey`、`score / elo / rating`、`display_name / displayName`、`votes`；最多 5000 条，按分数降序重排名次，重复 modelKey 保留最高分。

## POST /models/rankings/fetch

管理员接口。由服务端拉取一个 https JSON 地址后导入，最多等待 30 秒、文件不超过 5MB：

```json
{ "url": "https://example.com/leaderboard.json", "source": "lmarena", "asOf": "2026-12-01" }
```

## DELETE /models/rankings/snapshot

管理员接口。删除运行时榜单，恢复内置空快照。

---

# 索引、摘要与标签（/api/ai）

## GET /status

```json
{
  "configured": true,
  "queueConfigured": true,
  "features": { "semanticSearch": true, "summary": true, "imageTags": true, "renameSuggest": true }
}
```

## POST /index/all

为所有 `vector_indexed_at IS NULL` 的文件建立向量索引。需要队列；已有运行中任务时返回 `409`。

## POST /index/rebuild

清空全部索引标记并重新索引所有文件（先重置 `vector_indexed_at`，再入队）。

## POST /index/:fileId

单文件重新索引：摘要/标签/OCR/转写更新后用它把最新内容同步进向量库，无需重建全库。

## GET /index/status

返回最近一次索引任务。读取前会自动回收停滞超过 30 分钟的任务（标记 `failed`）。

## DELETE /index/task

取消当前运行中的索引任务。

## POST /summarize/batch / POST /tags/batch

批量摘要 / 批量标签，需要队列。返回任务对象。摘要任务按文件类型自动分流：文本/代码、PDF、Office、音频、视频走 summary（音视频先转写），图片走 tags 生成描述。文件体积上限取 `ai.summary.max_file_bytes`，图片与转写另有各自上限配置。

## POST /summarize/rebuild

重建全部摘要：不筛选 `ai_summary`，文本/文档/音视频重新入队（带 `force` 跳过 KV 摘要缓存），图片重新入队生成描述。已有运行中的摘要任务时返回 409。

## POST /tags/rebuild

重建全部图片标签：不筛选 `ai_tags`，所有图片重新入队生成标签与描述（描述覆盖写入 `ai_summary`）。已有运行中的标签任务时返回 409。

## GET /summarize/task / GET /tags/task

查询任务状态（同样会回收停滞任务）。

## DELETE /summarize/batch / DELETE /tags/batch

取消对应任务。

## POST /process-selected

```json
{ "fileIds": ["…"], "types": ["summary", "tags"] }
```

对选中文件提交摘要/标签任务（最多 100 个选中项）。选中项为文件夹时会逐级展开其中的所有后代文件；后端按文件类型分流：可摘要文件入 summary 队列，图片入 tags 队列。

## GET /tasks/failed-items?taskId=…&limit=50

失败明细，用于排查批量任务。

```json
{
  "taskId": "…",
  "taskError": "任务级错误（如停滞回收）",
  "taskStatus": "failed",
  "items": [{ "fileId": "…", "fileName": "…", "error": "失败原因", "attempts": 2, "updatedAt": "…" }]
}
```

## POST /tasks/retry-failed

```json
{ "taskId": "…", "fileIds": ["…"] }
```

把指定任务中失败的文件项重新入队；`fileIds` 省略时重试该任务全部失败项。返回重新入队的数量。

## POST /ocr/:fileId

对图片执行文字提取，结果写入 `files.ocr_text` 并重建检索文本；重复调用直接返回缓存，重新提取会触发 `invalidateAsset(reason='ocr')`。

## POST /transcribe/:fileId

对音频/视频执行 Whisper 转写，结果写入 `files.transcript_text`；仅支持 `audio/*`、`video/*`，体积上限由 `ai.transcription.max_file_size_bytes` 控制（默认 25MB）。

## GET /index/stats

可编辑文件 / 图片 / 其他文件的未摘要、未索引数量。

## GET /index/vectors?page=1&pageSize=20&search=

已索引文件列表，含真实 `chunkCount` 与 `indexedTextLength`（来自 `file_chunks`）。

## POST /index/vectors/batch-delete

```json
{ "fileIds": ["…"] }
```

最多 200 个；删除 `file_chunks` + Vectorize 向量，并重置 `vector_indexed_at`。

## DELETE /index/vectors/all

清空当前用户全部向量索引（分批处理，返回 `{ "deleted": n }`）。

## GET /index/sample/:fileId

索引详情：chunk 数、前 3 段正文预览、Vectorize 首块元数据。

## DELETE /index/:fileId

删除单个文件的向量索引并重置索引状态。

## POST /search

```json
{ "query": "关键词", "limit": 20, "threshold": 0.7, "mimeType": "可选" }
```

向量 + FTS5 混合检索（RRF 融合），返回文件记录。

## POST /summarize/:fileId / POST /tags/:fileId

单文件摘要 / 单图片标签。摘要支持纯文本、PDF/DOCX/PPTX/XLSX、图片描述（标签任务）与音视频（先转写）；PDF 在摘要模型声明 `pdf` 输入模态时走原生 `file` part，否则回退文本层抽取；Office 内嵌图片按 XML 原位置插入图片描述。默认命中 24h KV 摘要缓存，传 `?force=1` 强制重新生成并覆盖数据库摘要。

## POST /rename-suggest/:fileId

基于文件内容生成重命名建议。

## POST /name-suggest

```json
{ "content": "≥30 字符", "mimeType": "可选", "extension": "可选" }
```

---

# 用量与配额（/api/ai/usage）

## GET /summary?days=7

```json
{
  "days": 7,
  "totals": { "inputTokens": 0, "outputTokens": 0, "requests": 0 },
  "byDay": [{ "day": "2026-10-30", "inputTokens": 0, "outputTokens": 0, "requests": 0 }],
  "byModel": [{ "modelId": "@cf/…", "inputTokens": 0, "outputTokens": 0, "requests": 0 }],
  "byFeature": [{ "feature": "chat", "inputTokens": 0, "outputTokens": 0, "requests": 0 }]
}
```

记账口径：Agent 对话由 `OSSShelfAgent` 写入；摘要/标签/重命名/转写/向量化/模型测试与探测由 `socleRuntime` / `socleEmbed` / `socleProbe` 写入，会话标题、记忆提取与其余辅助文本由 `modelRuntime` 写入。`feature` 取值 `chat` / `summary` / `image_caption` / `image_tag` / `image_analysis` / `rename` / `test`。

## GET /quota

```json
{
  "allowed": true,
  "usedTokens": 0,
  "tokenLimit": 200000,
  "usedRequests": 0,
  "requestLimit": 200,
  "minuteRequests": 0,
  "minuteLimit": 20
}
```

---

# 可执行 AI 建议（/api/ai/suggestions）

## GET /suggestions

返回基于真实数据聚合的建议，每条建议的 `actions[]` 都带可执行的 `toolName + items`。

```json
{
  "success": true,
  "data": {
    "generatedAt": "2026-12-01T00:00:00.000Z",
    "counts": { "total": 3, "warning": 1, "critical": 0 },
    "suggestions": [
      {
        "id": "duplicate-files",
        "category": "storage",
        "severity": "warning",
        "title": "清理重复文件",
        "description": "发现 2 组重复文件，删除多余副本可释放约 20.0 MB。",
        "reason": "按内容 hash 分组后存在多个副本；建议保留每组最新一份。",
        "count": 2,
        "targets": [{ "id": "file-1", "label": "报告.pdf" }],
        "actions": [
          {
            "id": "delete-duplicates",
            "label": "删除 2 个重复副本",
            "toolName": "batch_delete",
            "items": [{ "label": "重复副本", "args": { "fileIds": ["file-1"] } }],
            "destructive": true,
            "estimatedAiCalls": 0
          }
        ]
      }
    ]
  }
}
```

## POST /suggestions/apply

```json
{
  "toolName": "revoke_share",
  "items": [{ "shareId": "share-1" }],
  "confirm": true
}
```

- `toolName` 必须在服务端白名单内；
- `batch_delete / revoke_share / purge_expired_shares / revoke_permission` 等不可恢复动作必须 `confirm: true`；
- 单次最多 50 项；返回逐项 `ok / result`。

```json
{
  "success": true,
  "data": {
    "successCount": 1,
    "failCount": 0,
    "results": [{ "toolName": "revoke_share", "label": "share-1", "ok": true, "result": {} }]
  }
}
```

---

# AI 文件整理（/api/ai/organize）

策略 D：规则打底 + AI 标签主题候选 + dry-run 预览 + 可撤销。只处理指定文件夹的直接子文件，不重命名文件，单批最多 200。

## POST /organize/preview

```json
{ "scopeFolderId": "folder-id", "strategy": "mixed", "maxFiles": 200 }
```

- `strategy`：`mixed`（默认）| `by_type` | `by_time`；
- 只写批次计划，不移动文件；
- 返回 `batchId`、`items[]`（含目标文件夹、依据、置信度、同名冲突）、`targetFolders[]`。

## POST /organize/apply

```json
{ "batchId": "batch-id", "selectedFileIds": ["file-1", "file-2"] }
```

- 不传 `selectedFileIds` 表示执行全部计划项；
- 同一批次只能执行一次；逐文件返回失败原因。

## POST /organize/revert

```json
{ "batchId": "batch-id" }
```

按 `ai_organize_moves` 记录反向移动；整理时创建的空文件夹会保留。

## GET /organize/batches

返回最近 10 个批次的策略、状态、计划数量与执行/撤销时间。

---

## 错误响应

```json
{ "success": false, "error": { "code": "…", "message": "…" } }
```

常见 `code`：

- `VALIDATION_ERROR`：参数不合法
- `NOT_FOUND`：会话/记忆/文件/任务不存在
- `CONFLICT`：已有同名任务在运行
- `AI_RATE_LIMIT` / `AI_QUOTA_EXCEEDED`：触发限流或配额
- `INTERNAL_ERROR`：服务端异常（含队列未配置）

## 相关文档

- [AI 功能说明](./AI_FEATURES.md)
- [部署说明](./deployment.md)
- [架构说明](./architecture.md)
