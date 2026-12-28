# OSSshelf AI 功能说明文档

**版本**: v3.2.0（含 main 未发布改动）
**更新日期**: 2026-12-01

> 接口明细见 [API_AI.md](API_AI.md)；本文只描述能力、模型与边界。

---

## v3.2.0 Agent 运行时升级（Cloudflare Agents SDK）

| 变化             | 说明                                                                                                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Agent 运行时** | 会话消息改由 `@cloudflare/ai-chat` 的 `AIChatAgent`（Durable Object）承载，支持断线续传、多端同步、审批后同轮继续                                                                         |
| **模型调用层**   | 新增 `lib/ai/modelRuntime.ts`，统一走 AI SDK provider（Workers AI / OpenAI 兼容 / Anthropic），Agent 与后台功能共用同一解析与调用入口；Workers AI 视觉统一走 chat messages + `image_url`，不按模型 ID 分支 |
| **真实用量**     | 每次调用写入 `ai_usage_events`；配额与限流已合并为全局用户限制 `ai.limit.*`（见 2026-12-02 增量）                                                                                          |
| **检索**         | 分块正文落 `file_chunks`，新增 FTS5 关键词召回、可选 rerank、`search_content` 工具                                                                                                        |
| **队列**         | 移除 KV 并发锁，改由 Queue `max_concurrency`；`ai_task_items` 提供逐文件幂等与真续跑；`agent_batch` 走 fileService                                                                        |
| **配置**         | 功能级模型配置从 KV 迁入 `ai_feature_config`（首次读取自动迁移）                                                                                                                          |
| **前端**         | `useOssShelfChat`（`useAgent` + `useAgentChat`）、`agentMessages` 映射、用量统计 Tab；旧 SSE 链路与 AgentEngine 已完全移除                                                                |

### 数据表

`ai_usage_events`、`file_chunks`、`ai_task_items`、`ai_feature_config`、`files_fts`（FTS5）；`ai_chat_messages` 作为管理端审计镜像保留（由 Agent `onFinish` 写入）

## Socle 组件化接入（2026-12-28）

- **代码包分发**：`@socle/*`（core / spec / adapters / catalog / components）不再通过 npm / `.npmrc` 安装；根目录 `pnpm socle:sync` 运行 `scripts/socle-sync.mjs`，从 Socle 控制台「组件包」分发口同步到 `vendor/socle/`，`apps/api/package.json` 用 `file:` 依赖。同一脚本支持 `--component-packages @socle/ossshelf-ai --components-out apps/api/src/lib/ai/ossshelf-ai [--check]`（`pnpm socle:sync:manifests` / `pnpm socle:check:manifests`）校验或同步 `apps/api/src/lib/ai/ossshelf-ai/*.json`；控制台地址默认取 `apps/api/wrangler.toml` 的 `[vars] SOCLE_CONSOLE_URL`（`https://socle.wold.workers.dev`），`--console` 或 `SOCLE_CONSOLE_URL` 环境变量可覆盖。
- **后台 AI 功能**：摘要（`ossshelf.file-summary`）、图片描述（`ossshelf.image-caption`）、图片标签（`ossshelf.image-tags`）、OCR（`ossshelf.image-ocr`）、重命名（`ossshelf.rename-file` / `ossshelf.rename-content`）、转写（`ossshelf.transcribe`，transcribe 执行器）、向量化（`ossshelf.embed`，embed 执行器）改由 `lib/ai/socleRuntime.ts` / `socleEmbed.ts` 经 Socle 组件运行时 + 内核执行；模型配置、密钥解密、feature 级模型、思考参数、视觉超时映射到组件 host/user/call 覆盖层；配额预扣、结算与 `ai_usage_events` 记账仍在 OSSshelf。
- **模型测试 / 视觉探测 / 批量探测**：`lib/ai/socleProbe.ts` 经 Socle 内核直调单模型配置（不解析用户配置、不做 fallback、不记账）；`/api/ai-config/test` 文本连通性测试、视觉探测（`visionProbe.ts`）与批量探测的文本流式 TTFT（`probeService.ts`）统一走该入口；按 `modelId` 的视觉探测复用 `ossshelf.image-caption` 组件（含配额与记账）。
- **只读子代理**：`run_subagent` 改由 `ossshelf.readonly-subagent` + Socle `agent` 执行器运行工具调用循环（OpenAI 兼容 / Anthropic / Workers AI 工具调用协议）；只读工具子集由 `buildAgentTools` 生成并经 `ToolDefinition` 注入，永不注入写工具；步数预算与配额口径不变。
- **主 Agent 与流式对话**：`OSSShelfAgent` 的 DO 会话、流式 UI 消息与写操作审批仍留在 OSSshelf，工具目录与实现仍以 `lib/ai/agentTools` / `toolAdapter.ts` 为事实源；只读调研路径与后台功能已统一使用 Socle 内核与组件。
- **仍走 AI SDK 的边界（`lib/ai/modelRuntime.ts`）**：仅 `OSSShelfAgent` 流式会话（`streamText` + DO 审批/UI 消息流）不迁 Socle。会话标题、历史压缩、记忆提取、工具内文本与 PDF 原生摘要已改由 `socleRuntime.completeText` 走 Socle 内核（含降级链与配额记账）；PDF 原生输入以 Socle chat `file` 内容块（base64 data URL）发送，OpenAI 兼容转 `file` part、Anthropic 转 `document` block；模型测试与探测走 `socleProbe`。
- **Socle 客户端管理（`lib/ai/socleManager.ts`）**：后台「管理员面板 → Socle 管理」（`/admin/socle`，组件 `components/socle/SocleClientManagerPanel.tsx`）挂载控制台托管的远程管理组件，可查看内置与已安装声明式组件包（`@socle/ossshelf-ai`）的集成状态与版本；「一键同步组件包」调用 `POST /api/socle/sync` 把全部内置与已安装包升级到注册中心最新兼容非插件版本（不降级、单个失败不影响其余），也可单个安装 / 更新 / 卸载 manifest-only 组件包。安装记录写 D1 `socle_component_packages`（迁移 `134`）；`socleRuntime.ts` / `socleEmbed.ts` 执行组件时按组件 id 优先读取覆盖 manifest（读取失败回落内置），定义代码插件的包拒绝安装，接口均为管理员权限且变更写审计日志。`@socle/*` 代码包只读展示版本，每次部署构建由 `build:web` / `build:api` / `deploy:api` 自动执行 `socle:auto-sync` 检查并跟随注册中心最新版本；从零集成文档见 Socle 控制台公开页 `/docs`。

## 2026-11-26 增量：任务编排内核与配置化

| 变化 | 说明 |
| --- | --- |
| **任务事实源** | 新增 `ai_task_runs / ai_task_steps / ai_task_events`（迁移 123）。`update_plan` 不再只渲染，而是落库为步骤状态机；断线、DO 回收、审批挂起后可按 `currentStepId` 续跑 |
| **失败重试** | 步骤失败按 `ai.task.max_retries` 回到 pending，超过 `ai.task.dead_letter_after` 落 failed 并写 `step_dead_letter` 事件，不再无限重试或静默吞 |
| **续跑入口** | `GET /api/ai-chat/sessions/:id/run` 返回进行中任务；`POST /api/ai-chat/runs/:id/resume` 把中断步骤退回 pending 并给出续跑消息；前端在失败/待审批时显示「继续执行」 |
| **FTS 修复** | 070 的 `files_fts` 列名是 `id`，110 的同名声明被 `IF NOT EXISTS` 跳过，导致运行时永远回退 LIKE。迁移 122 新建 `files_fts_v2(file_id, …)` 并回填；查询改为前缀匹配（`"词"*`），中文两字关键词才真正命中。迁移 133 修正旧 `files_fts`（external content）的 UPDATE/DELETE 触发器，改用 FTS5 官方 `'delete'` 命令，避免修改摘要时索引报错或错乱 |
| **统一检索** | `retrievalService.ts` 收敛为「向量 + FTS → RRF → 一次文件行过滤」；删除 `smart_search` 的 1.2/0.8 固定权重与 `search_files` 的 LIKE 补漏，阈值/倍数/`rrf_k` 全部读 `ai.rag.*` |
| **配额单点** | `completeText` / embedding / rerank 均在调用前预扣 token、调用后按真实（或估算）用量结算；轮内二次调用 `countRequest=false`，一次用户消息只占一次请求数。rerank 配额不足时降级为融合排序 |
| **安全** | 所有工具结果统一加 `_untrusted`（不再只在截断时）；AI 路由禁止 API Key（403 `A001`）；`generate_summary / generate_tags` 纳入写操作审批 |
| **上传即上下文** | 输入区支持本地文件上传与拖入，复用文件系统预签名上传（配额/去重/Telegram 分片/权限全部沿用），成功后自动加入 @ 引用并进入自动 AI 处理 |
| **工具目录** | 新增 `GET /api/ai-chat/tools`，前端 label/category 由后端 `TOOL_DEFINITIONS` 派生（描述前缀【】解析 + 分类表反查），删除手写 100+ 映射；前端只保留图标与分类说明 |
| **前端状态** | AIChat 的 19 个 `useState` 收敛到单一 `useReducer`（`pages/aiChat/useAIChatUi.ts`），字段 setter 保持 `useState` 同签名，函数式更新读 ref 最新值 |
| **孤儿清理** | 每日 Cron 新增 `runAiOrphanCleanup`：清理无文件归属的 `file_chunks`（先删向量）、无任务的 `ai_task_items`、无 run/无会话的 `ai_task_*`、无会话的 `ai_memories`；每类最多 10×100 行，避免超时 |
| **配置化** | 注册表新增 35 项（agent 上下文分配、rag 阈值、task 重试、tool 注入、ui 超时/推荐语、quota 预估）；新增 `GET /api/ai-config/effective` 下发非敏感项；配置写入递增 KV 版本号，≤2s 跨 isolate 失效；`aiConfigRegistry.test.ts` 静态守卫「有注册必被读、被读必已注册」 |

## 2026-11-26 增量（第二批）：上传解析、token 估算与引用修复

| 变化 | 说明 |
| --- | --- |
| **引用文件随消息持久化** | 引用文件改由消息 `metadata.mentionedFiles` 携带（此前放在 `sendMessage` 的 `options.metadata`，只影响请求、不落消息，刷新后引用消失）；DO 持久化后由 `seedFromAudit` 按 `ai_chat_messages.mentioned_files` 还原，旧数据 `["id"]` 会回查文件名 |
| **未建会话也能选模型** | 模型下拉不再依赖 WS 连接状态；无会话时选择只作为下一条对话的默认模型（`sessionActive=false` 时下拉顶部有说明），有会话时选择会 `PUT /api/ai-chat/sessions/:id { modelId }` 写回 |
| **批量引用解析** | 新增 `POST /api/files/batch-get`（最多 100 个 id，只返回本人未删除文件）；`AssistantContent` 一次补齐所有缺名 `[FILE:id:name]`，不再为每个引用发一次 `filesApi.get` |
| **token 估算可配置** | `estimateTokens(text, { charsPerToken, cjkTokensPerChar })` 按 CJK / 非 CJK 字符分别计数（不再按"中文占比整体切系数"）；系数注册为 `ai.agent.token_chars_per_token`（默认 4）与 `ai.agent.cjk_tokens_per_char`（默认 0.67），经 `ContextBudget.tokenEstimate` 单点下发给预算裁剪；真实用量仍以模型 `usage` 为准 |
| **资产失效统一入口** | `invalidateAsset(env, fileId, { reason, reindex })`：改名/描述/摘要/标签/索引完成后统一同步 FTS，`reindex` 为真时重新排队向量索引；`fileService`、`features`、`aiTaskQueue` 共 6 个调用点收敛，动态导入避免模块环 |
| **上传资产解析（IngestPolicy）** | 迁移 124 新建 `ai_ingest_assets`；`POST /api/ai-chat/assets` 登记 `{ steps: ['index'｜'summary'｜'tags'], ocr }` 并按步骤各自排队，`GET` 读状态、`POST /retry` 只重试失败步骤；`status` 由 `ai_tasks` 实际状态派生并回写（`ready/partial/failed/processing`），队列中断不会永远停在处理中；`ai.ingest.max_file_bytes` / `ai.ingest.max_attempts` 可配，设置页新增「上传解析」分类 |
| **已知边界** | OCR 与音视频转写均支持按文件手动触发（`POST /api/ai/ocr/:fileId`、`POST /api/ai/transcribe/:fileId`），结果写 `files.ocr_text` / `files.transcript_text` 并重建检索文本；上传解析的 `policy.ocr` 仍未接入自动 OCR（响应 `ocrSupported:false`），页码/行号锚点未实现；资产卡片 UI 未接；token 估算仍是近似值而非厂商 tokenizer |

### 上下文预算分层

总量唯一来源 `ai.agent.max_context_tokens`，各层按配置分配：

| 层 | 内容 | 配置 |
| --- | --- | --- |
| L1 | 任务状态（目标/步骤/当前步） | `ai.agent.task_state_ratio` |
| L2 | 本次引用文件与文件夹 | `ai.agent.context_asset_ratio`、`ai.agent.max_context_files` |
| L3 | 检索片段 | `ai.rag.context_top_k` |
| L4 | 历史消息 | `ai.agent.context_history_ratio`、`ai.agent.min_keep_messages` |
| L5 | 工具结果 | `ai.tool.max_result_bytes` |

实际总量还会被模型能力约束：

```text
预算 = min(ai.agent.max_context_tokens, model.contextWindow ?? ai.agent.fallback_context_tokens)
       × (1 - ai.agent.context_reserve_ratio)
```

模型未声明 `contextWindow` 时回落 `ai.agent.fallback_context_tokens`（默认 128k），避免 128k 模型被 200k 预算撑爆。

---

## 2026-12-02 增量：配额放宽、智能度、批量探测与文档抽取

| 变化 | 说明 |
| --- | --- |
| **全局用户限制** | 迁移 131 把旧 `ai.quota.*` / `ai.rate.*` 合并为 `ai.limit.*`，只对非管理员生效；`ai.limit.enabled=false` 全员不限，`ai.limit.admin_exempt=true` 时管理员直接放行且不写计数器。日 token / 日请求在 `reserveAiQuota` 生效，每分钟请求在 `aiRateLimit` 中间件生效 |
| **默认值放宽** | max_steps 20→50、上下文 100k→200k、引用文件 5→10、工具定义 60→100、文本分块 1500→4000、工具结果 16KB→64KB、图片 5MB→10MB、请求超时 30s→60s、视觉 120s→180s、rerank 默认开启 |
| **上下文链路** | 模型解析前置，`contextWindow` 参与预算计算；未配置时回落 128k，输出预留 `ai.agent.context_reserve_ratio`（默认 0.2） |
| **语义工具选择** | `ai.tool.selection_mode=hybrid` 先向量召回 `ai.tool.semantic_top_k` 个工具，再叠加关键词分组；embedding 不可用时自动回退纯关键词 |
| **历史压缩** | 超预算先摘要再丢弃：`ai.agent.compaction_enabled` / `compaction_max_tokens` / `compaction_model`；摘要失败静默回退为直接截断 |
| **只读子代理** | `run_subagent` 把「先调研再执行」拆成独立步数预算（`ai.agent.subagent_max_steps` / `subagent_allowed_tools`），只允许只读工具 |
| **模型回退** | `ai.model.fallback_enabled` + `ai.model.fallback_models`，主模型限流/超时/配置错误时按序回退；用量按实际成功模型记账 |
| **记忆异步** | `ai.agent.memory_extract_async=true` 时记忆提取走 `ctx.waitUntil`，不阻塞回复 |
| **批量探测** | `POST /api/ai-config/models/probe-batch` 只测可用性与延迟（连通性、TTFT、p50/p95、成功率），不做质量评分；结果写 `ai_model_probe_runs` / `ai_model_probe_results`，队列消息类型 `model_probe` |
| **外部榜单** | 设置页「模型外部榜单」支持 JSON 导入 / URL 拉取 / 恢复内置（管理员）；快照存 D1 `ai_catalog_snapshot`，默认为空、不伪造分数；`apps/api/scripts/sync-model-rankings.mjs` 仍可用于离线生成内置快照 |
| **文档抽取** | DOCX/PPTX/XLSX（ZIP+XML）与 PDF（Workers AI `toMarkdown`，失败回退本地文本层），正文写 `files.document_text`；DOCX/PPTX 内嵌图片按 XML 原位置插入 `[图片内容：…]`（复用 OCR/图片描述模型，单图 ≤5MB、最多 10 张），XLSX 图片统一追加到表末；索引、摘要与对话 `read_file_text` 自动复用；`extract_version` 落后时自动重跑；扫描版 PDF 无文本层仍需 OCR |
| **PDF 原生输入** | 摘要模型声明 `inputModalities` 含 `pdf` 时，PDF 以 Socle chat `file` 内容块（base64 data URL）经内核发送（OpenAI 兼容转 `file` part、Anthropic 转 `document` block），失败自动回退文本层抽取；体积上限与摘要统一取 `ai.summary.max_file_bytes` |
| **自动 OCR / 转写** | `ai.ocr.auto_enabled`（默认关）、`ai.transcription.auto_enabled`（默认开，仅 Workers AI Whisper、≤25MB），结果并入检索文本；无 ffmpeg，故不做视频关键帧/视觉分析 |
| **模型能力展示** | 输入模态补齐 `pdf`；元数据按输出模态派生能力，生图/语音模型不再误标为对话；未知能力与输入模态在模型卡片原样展示 |
| **功能模型配置** | 独立「功能模型」标签页：摘要/图片描述/图片标签/OCR/智能重命名；OCR 可单独指定视觉模型，留空依次回退图片描述模型、默认视觉模型；下拉来源包含已添加模型、Workers AI 目录、全局回退模型 |
| **全局回退模型** | 系统配置中的回退列表改为模型选择器，可增删排序；值存 `modelId` 以便跨用户按同名模型解析 |

---

## 📋 目录

- [功能概述](#功能概述)
- [AI 提供商管理](#ai-提供商管理)
- [AI 对话系统](#ai-对话系统)
- [Agent 运行时](#agent-运行时)
- [智能工具集](#智能工具集)
- [AI 文件处理功能](#ai-文件处理功能)
- [多模型支持](#多模型支持)
- [AI 配置中心](#ai-配置中心)
- [功能级模型配置](#功能级模型配置)
- [AI 系统配置](#ai-系统配置)
- [批量操作](#批量操作)
- [向量库管理](#向量库管理)
- [移动端支持](#移动端支持)
- [技术架构](#技术架构)

---

## 功能概述

v2.7.0 版本对 AI 模块进行了全面升级，核心变化如下：

| 功能                       | 说明                                                | 版本                     |
| -------------------------- | --------------------------------------------------- | ------------------------ |
| **Planning 层**            | `update_plan` 工具、ExecutionPlan 接口、实时进度    | v2.7.0 新增              |
| **跨会话语义记忆**         | D1+Vectorize 双存储、自动提取/召回、记忆管理 UI     | v2.7.0 新增              |
| **工具 Few-shot Examples** | ToolDefinition examples 字段、弱模型准确率提升      | v2.7.0 新增              |
| **批量操作队列打通**       | batch_move/batch_delete、BATCH_THRESHOLD=20         | v2.7.0 新增              |
| **文件拖拽注入**           | 拖拽文件到对话框、自动填入 contextFileIds           | v2.7.0 新增              |
| **@文件快捷引用**          | @mention 下拉框、键盘导航、Chip 展示                | v2.7.0 新增              |
| **对话消息引用/追问**      | 右键引用消息、[引用] 前缀拼接                       | v2.7.0 新增              |
| **模型熔断器**             | 三态状态机、连续失败3次熔断、10分钟恢复             | v2.7.0 新增              |
| **Reasoning 展示优化**     | 默认折叠、streaming 自动展开、字数统计              | v2.7.0 增强              |
| **对话式权限管理**         | 自然语言授权、expiresInDays参数、已过期权限查询     | v2.6.0 新增              |
| **对话式文件创建**         | 草稿预览、多轮起草流程、DraftPreview组件            | v2.6.0 新增              |
| **智能整理建议**           | 四维度分析（命名/标签/归类/结构）、可执行建议       | v2.6.0 新增              |
| **文件集合分析**           | 多场景分析（对比/总结/时间脉络）、aiSummary代理     | v2.6.0 新增              |
| **80+ 个智能工具**        | 覆盖文件操作、权限管理、分享链接等 13 个模块       | v2.3.0 新增, v2.7.0 扩展 |
| **模型库大幅扩展**         | 16 个厂商 80+ 个模型，覆盖 2025 年最新推理/视觉模型 | v2.5.0 新增              |
| **Agent 引擎增强**         | Token 预算管理、降级机制改进、统计增强              | v2.5.0 增强              |
| **AI 供应商管理**          | 40 个预设 + models.dev 目录（296 家）+ 自定义连接，供应商级 Key、模型自动发现 | v2.4.0 新增, v3.0.0 重构 |
| **Agent 引擎重构**         | ReAct 架构，多轮推理，链式调用                      | v2.3.0 重构              |
| **智能意图识别**           | 自动识别搜索、视觉、内容理解等意图                  | v2.3.0 新增              |
| **写操作确认**             | 敏感操作需用户确认后执行                            | v2.3.0 新增              |

### v2.7.0 AI 新功能详解

#### 1. Planning 层——结构化任务规划（1.1）

**核心能力**：

- 复杂任务由模型调用 `update_plan` 工具生成结构化执行计划
- 计划以工具调用结果随 WebSocket 流式下发，前端渲染 PlanProgressBar
- 每完成一步，模型再次调用 `update_plan` 更新步骤状态

**ExecutionPlan 接口**：

```typescript
interface ExecutionPlan {
  goal: string; // 任务目标
  steps: Array<{
    id: string; // step-1, step-2 ...
    description: string; // 人类可读描述
    toolHint?: string; // 预期使用的工具
    status: 'pending' | 'running' | 'done' | 'skipped';
  }>;
  estimatedToolCalls: number; // 预估工具调用次数
}
```

**工作流程**：

```
用户输入复杂任务
       ↓
模型判断复杂度，先调用 update_plan（goal + steps）
       ↓
工具结果随流下发 → 前端渲染 PlanProgressBar
       ↓
逐步执行 → 每步完成再次调用 update_plan 更新状态
```

#### 2. 跨会话语义记忆系统（1.2）

**架构设计**：

| 特性         | 说明                                     |
| ------------ | ---------------------------------------- |
| 双存储       | D1（结构化查询）+ Vectorize（语义检索）  |
| 命名空间隔离 | `memory:{userId}` 区别于 `file:{userId}` |
| 记忆类型     | operation / preference / path / file_ref |
| 召回策略     | 时间优先 + 向量语义匹配兜底              |
| 召回数量     | top-3（每次对话注入）                    |

**MemoryFact 接口**：

```typescript
interface MemoryFact {
  type: 'operation' | 'preference' | 'path' | 'file_ref';
  summary: string; // 一句话概括
  sessionId: string;
  createdAt: string;
}
```

**记忆生命周期**：

```
对话进行中 → 用户操作、偏好表达
       ↓
对话结束（waitUntil）
       ↓
LLM 提取 3-5 条结构化事实
       ↓
写入 D1 ai_memories 表 + Vectorize mem_{memoryId} 向量
       ↓
下次对话开始时 → recallMemories() 召回 top-3
       ↓
拼入 system prompt [历史记忆] 区域
```

**API 端点**：

- `GET /api/ai-chat/memories?type=operation&limit=20&offset=0`
- `POST /api/ai-chat/memories/batch-delete`
- `DELETE /api/ai-chat/memories`
- `DELETE /api/ai-chat/memories/:memoryId`

**前端管理界面**：AISettings 页面新增「记忆管理」Tab

#### 3. 工具定义 Few-shot Examples（1.3）

**ToolDefinition schema 扩展**：

```typescript
interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
    examples?: Array<{
      // v2.7.0 新增
      user_query: string; // 触发这个工具的典型用户问题
      tool_call: object; // 对应的参数示例
    }>;
  };
}
```

**覆盖工具**：search_files、smart_search、filter_files、draft_and_create_file、move_file 等

**效果**：弱模型工具选择准确率显著提升

#### 4. 批量操作队列打通（1.4）

**新增工具**：

| 工具名称       | 功能                 | 阈值  | 降级策略          |
| -------------- | -------------------- | ----- | ----------------- |
| `batch_move`   | 批量移动文件         | 20 个 | 队列失败→同步执行 |
| `batch_delete` | 批量删除文件（软删） | 20 个 | 队列失败→同步执行 |

**返回格式（异步入队）**：

```json
{
  "status": "queued",
  "taskId": "task-uuid",
  "message": "批量移动任务已提交到队列（共 50 个文件），预计 3 分钟完成",
  "totalFiles": 50,
  "estimatedMinutes": 3,
  "_next_actions": ["可通过 GET /api/ai/index/status 查看进度"]
}
```

#### 5. 文件拖拽注入（2.2）

**交互方式**：从文件列表拖拽文件到对话框

**实现细节**：

- `onDragOver` / `onDragLeave` / `onDrop` 事件处理
- 自动填入 `contextFileIds`
- 消息框显示「附带文件：xxx.pdf」Chip 样式
- 支持多文件拖拽

#### 6. @文件快捷引用（2.2）

**交互方式**：输入 `@` 触发下拉框

**实现细节**：

- debounce 300ms 防抖搜索
- 下拉框展示文件列表（名称 + 路径 + 图标）
- 键盘导航支持（ArrowDown/ArrowUp/Enter）
- 选中后显示 Chip，点击可移除

#### 7. 对话消息引用/追问（2.2）

**交互方式**：右键/长按消息 → 选择「引用此消息」

**实现细节**：

- 输入框顶部显示引用预览条（可关闭）
- 发送时拼接 `[引用]: 原始消息内容\n\n用户问题`
- Agent 可针对历史消息追问和上下文延续

#### 8. 模型熔断器（3.3）

**状态机**：

```
closed（正常）──失败计数≥3──→ open（熔断）
     ↑                            │
     │                     10分钟超时
     │                            ↓
     └──── half-open（半开探测）←──┘
                │
          试探成功 → closed
          试探失败 → open
```

**配置参数**：

| 参数                   | 值             | 说明                   |
| ---------------------- | -------------- | ---------------------- |
| FAILURE_THRESHOLD      | 3              | 连续失败次数阈值       |
| RECOVERY_TIMEOUT_MS    | 10 _ 60 _ 1000 | 熔断恢复时间（10分钟） |
| CIRCUIT_BREAKER_PREFIX | 'circuit:'     | KV 存储键前缀          |

**错误分类**：

- `model_error`：触发熔断（模型本身错误、429 限流等）
- `network_timeout`：不触发熔断（直接重试）
- `unknown`：记录日志

**集成位置**：`OSSShelfAgent` 的 `streamText` 调用链（v3.2.0）

### v2.7.0 安全性与稳定性修复详解 🛡️

#### 9. AI 对话中断恢复（流式输出稳定性）

**问题**：流式输出被中断（卡死/手动停止）时，已输出内容消失。

**修复方案（三层联动）**

| 层级                     | 修改                                                                                     | 效果                     |
| ------------------------ | ---------------------------------------------------------------------------------------- | ------------------------ |
| **API 层** (`api.ts`)    | 请求前检查 `signal.aborted`；流循环中检查中断信号；统一抛出 `DOMException('AbortError')` | 防止中断后重试逻辑误捕获 |
| **类型层** (`types.ts`)  | `AiChatMessage` 新增 `aborted?: boolean` 字段                                            | 明确标记中断状态         |
| **UI 层** (`AIChat.tsx`) | 中断时 `content: m.content \|\| ''` 保留内容；显示"输出已中断" + "重新生成"按钮          | 用户可看到已有输出并继续 |

**前端 UI 表现**

- 被中断的 assistant 消息底部显示 amber 色提示条：「⏹ 输出已中断」
- 消息正常展示已接收的文本、工具调用卡片等
- 消息操作栏显示"重新生成"入口
- user 消息的 `mentionedFiles` 以 Chip 形式展示引用文件列表

#### 10. 安全漏洞全面修复（22 项）

**P0 — Critical（4 项）**

| 漏洞           | 影响                           | 修复方式                                    |
| -------------- | ------------------------------ | ------------------------------------------- |
| 跨用户数据泄露 | 用户 A 可遍历用户 B 文件夹     | `collectFolderFiles` 增加 userId 过滤       |
| WebDAV OOM     | 大文件夹 DELETE/MOVE/COPY 崩溃 | 改用 SQL `like(path, ...)` 查询替代内存过滤 |
| 时序攻击       | 分享密码比对泄露长度信息       | `timingSafeEqual()` 常量时间比较 + KV 限流  |
| CSRF 绕过      | 未知 origin 回退到白名单首项   | CORS fallback 返回 `undefined` 拒绝         |

**P1 — High（6 项）**

| 漏洞            | 影响                          | 修复方式                                                      |
| --------------- | ----------------------------- | ------------------------------------------------------------- |
| Token 缓存泄漏  | CDN 缓存 Query Token 认证信息 | `Cache-Control: private, no-store, no-cache, must-revalidate` |
| sortBy SQL 注入 | 动态字段访问导致注入          | `ALLOWED_SORT_FIELDS` 白名单 + switch 映射                    |
| 流式下载 OOM    | 大文件下载撑爆 Worker 内存    | `s3Get()` → Response body 直接透传                            |
| TOCTOU 竞态     | 下载计数先读后写丢失更新      | 原子 CAS: `UPDATE ... WHERE count < limit`                    |
| WebDAV 暴力破解 | 无限次密码尝试                | IP 维度 KV 限流 5min/10次 → HTTP 429                          |
| 直链滥用        | 无限制调用直链下载            | IP+Token 双维度限流 60次/分钟                                 |

**P2/P3 — Medium/Low（8 项）**

- 广播过滤器字段修正（`role` → `emailVerified`）
- 错误码去重（`TOKEN_EXPIRED`: A001 → A006）
- 类型安全强化（`any[]` → 具体泛型类型）
- 权限常量提取（消除重复定义）
- 缩略图参数边界校验（`clamp(16, 2048)`）
- ESM require 冗余清理
- 魔术数字命名常量化

#### 11. 额外稳定性修复（7 项）

| 问题                  | 严重程度 | 修复方案                                |
| --------------------- | -------- | --------------------------------------- |
| storageUsed 竞态条件  | 🔴 高危  | 原子方法 `updateUserStorage()` 统一替换 |
| 文件列表无分页        | 🔴 高危  | SQL ORDER BY + limit/offset 分页        |
| softDelete 不释放配额 | 🟡 中危  | 软删除时立即扣减 storageUsed            |
| JWT 无 refresh token  | 🟡 中危  | 新增静默续期机制                        |
| Analytics 全量扫描    | 🟡 中危  | SQL GROUP BY 替代 JS 聚合               |
| 分享上传绕过配额      | 🟡 中危  | 增加 owner storageUsed 校验             |
| LIKE 搜索未转义       | 🔵 低危  | `%` / `_` 自动转义                      |

#### 12. 性能优化（5 项）

1. **SQL 排序 + 分页**：文件列表 ORDER BY 替代 JS .sort()
2. **AI 队列背压**：per-user 并发槽位上限
3. **cleanup 分批**：每批 100 条硬删除
4. **WebDAV 原子化**：统一 updateUserStorage()
5. **向量断点续传**：记录最后处理位置

#### 13. 新增功能（6 项）

| 功能              | 说明                             |
| ----------------- | -------------------------------- |
| 📁 文件夹大小统计 | FileDetailPanel 展示递归占用空间 |
| 🔍 增量向量索引   | 上传自动触发，新文件立即可搜     |
| 📦 Zip 打包下载   | 文件夹一键打包                   |
| 📋 文件访问日志   | 文件维度访问记录                 |
| 🏷️ 标签全局管理   | 合并/重命名/批量删除             |
| 📄 AI 对话导出    | Markdown 导出                    |

### v2.6.0 AI 新功能详解

#### 1. 对话式权限管理

**新增能力**：

- `grant_permission` 工具新增 `expiresInDays` 参数
  - 支持自然语言过期时间表达："30天后过期"、"7天后失效"
  - 工具层自动将天数转换为 expiresAt ISO 字符串

- 新增 `list_expired_permissions` 工具
  - 查询已过期的文件授权
  - 支持查询快过期授权（withinDays 参数）
  - 返回结果可直接用于批量撤销操作

- PERMISSION_PATTERNS 扩展
  - 新增口语化表达匹配：把.*给、让.*只能看、让.*只读、收回.*权限、过期.\*授权等

**使用示例**：

```
用户: "把设计文件夹给小明只读，30天后过期"
AI: 调用 grant_permission(folderId, userId, 'read', expiresInDays=30)

用户: "清理所有已过期授权"
AI: 调用 list_expired_permissions() → 逐个 revoke_permission()
（写操作由系统自动弹出确认卡片）
```

#### 2. 对话式文件创建（含草稿预览）

**工作流程**：

1. 用户请求创建文件（如"帮我写一个README"）
2. Agent 调用 `draft_and_create_file` 工具，携带 fileName 与 draftContent
3. 工具进入待确认状态（needsApproval），前端 ToolCallCard 渲染 DraftPreview 展示草稿
4. 用户点击"确认执行"后，工具真正创建文件（无需二次调用）

**DraftPreview 组件特性**：

- 支持 Markdown 渲染（react-markdown）
- 支持代码高亮（highlight.js）
- 支持纯文本显示
- 根据 fileName 扩展名自动选择渲染方式
- 最大高度 256px，超出可滚动

#### 3. 智能整理建议

**四维度分析**：

| 维度     | 检测规则                                                   | 建议操作                 |
| -------- | ---------------------------------------------------------- | ------------------------ |
| 命名问题 | 匹配 IMG*/DSC*/截图/未命名/Untitled/New 开头或纯数字文件名 | batch_rename             |
| 标签缺失 | aiTags 为空但 aiSummary 非空                               | auto_tag_files           |
| 归类建议 | 根目录文件且同类型>3个                                     | move_file 归入同一文件夹 |
| 结构问题 | 单文件夹直接子文件数>100 或路径层级>5                      | 拆分文件夹或平铺结构     |

**返回格式**：

```json
{
  "scannedCount": 500,
  "namingIssues": [
    { "fileId": "...", "currentName": "IMG_001.jpg", "issue": "不规范命名" }
  ],
  "missingTags": [...],
  "relocateSuggestions": [...],
  "structureIssues": [...],
  "_next_actions": ["可调用 batch_rename", "可调用 auto_tag_files", "可调用 move_file"]
}
```

#### 4. 文件集合分析

**支持的分析类型**：

| analysisType     | 说明                     | 适用场景               |
| ---------------- | ------------------------ | ---------------------- |
| `summary`        | 生成整体报告             | 了解文件夹全貌         |
| `compare`        | 对比异同点               | 版本对比、文档差异分析 |
| `extract_common` | 提取共同主题/条款/关键词 | 合同分析、论文要点提取 |
| `timeline`       | 按时间顺序梳理脉络       | 项目进展、历史事件梳理 |

**技术优势**：

- 优先使用 aiSummary 减少实际文件读取（性能优化）
- 支持三种范围：folder（文件夹）、tag（标签）、starred（收藏）
- 默认最多分析20个文件（可配置 maxFiles）
- 由 Agent 主模型自行分析和总结（灵活性强）

---

## AI 提供商管理

采用「供应商连接 + 模型」两层结构：

- **供应商连接**（`ai_providers`）：协议、Base URL、加密 API Key、自定义请求头、启停；
- **模型**（`ai_models`）：模型 ID、能力、上下文、价格、思考参数；
- 一个连接可挂多个模型，共用同一份 Key。

### 预设目录（40 个）

事实源已上收到 `@socle/catalog`（`packages/catalog/src/presets.ts`，经 `vendor/socle/catalog` 的 `file:` 依赖引入，本仓 `apps/api/src/lib/ai/providers/providerPresets.ts` 只做转发），下表为速查；新增预设或更新元数据须在 Socle 仓库同步 `scripts/sync-models-dev.mjs` 白名单并运行 `pnpm --filter @socle/catalog sync:models`，再运行本仓 `pnpm socle:sync` 更新 vendored 代码包。

| 地区 | 预设                  | 协议        | 默认 Base URL                                             |
| ---- | --------------------- | ----------- | --------------------------------------------------------- |
| 国内 | DeepSeek              | OpenAI 兼容 | `https://api.deepseek.com`                                |
| 国内 | 硅基流动              | OpenAI 兼容 | `https://api.siliconflow.cn/v1`                           |
| 国际站 | 硅基流动国际站        | OpenAI 兼容 | `https://api.siliconflow.com/v1`                          |
| 国内 | 月之暗面 Kimi         | OpenAI 兼容 | `https://api.moonshot.cn/v1`                              |
| 国际站 | 月之暗面 Kimi 国际站  | OpenAI 兼容 | `https://api.moonshot.ai/v1`                              |
| 国内 | 智谱 AI               | OpenAI 兼容 | `https://open.bigmodel.cn/api/paas/v4`                    |
| 国内 | 阿里通义千问          | OpenAI 兼容 | `https://dashscope.aliyuncs.com/compatible-mode/v1`       |
| 国际站 | 阿里通义千问国际站    | OpenAI 兼容 | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`  |
| 国内 | 火山引擎豆包          | OpenAI 兼容 | `https://ark.cn-beijing.volces.com/api/v3`                |
| 国内 | 百度千帆              | OpenAI 兼容 | `https://qianfan.baidubce.com/v2`                         |
| 国内 | 腾讯混元              | OpenAI 兼容 | `https://api.hunyuan.cloud.tencent.com/v1`                |
| 国内 | MiniMax               | Anthropic   | `https://api.minimax.io/anthropic/v1`                     |
| 国内 | 阿里魔搭 ModelScope   | OpenAI 兼容 | `https://api-inference.modelscope.cn/v1`                  |
| 国内 | 阶跃星辰              | OpenAI 兼容 | `https://api.stepfun.com/v1`                              |
| 国内 | 商汤日日新            | OpenAI 兼容 | `https://token.sensenova.cn/v1`                           |
| 国内 | 小米 MiMo             | OpenAI 兼容 | `https://api.xiaomimimo.com/v1`                           |
| 国内 | 七牛云 AI             | OpenAI 兼容 | `https://api.qnaigc.com/v1`                               |
| 国际 | OpenAI                | OpenAI 兼容 | `https://api.openai.com/v1`                               |
| 国际 | Anthropic Claude      | Anthropic   | `https://api.anthropic.com/v1`                            |
| 国际 | Google Gemini         | OpenAI 兼容 | `https://generativelanguage.googleapis.com/v1beta/openai` |
| 国际 | NVIDIA NIM            | OpenAI 兼容 | `https://integrate.api.nvidia.com/v1`                     |
| 国际 | Meta Llama            | OpenAI 兼容 | `https://api.meta.ai/v1`                                  |
| 国际 | Cohere                | OpenAI 兼容 | `https://api.cohere.ai/compatibility/v1`                   |
| 国际 | AI21 Labs             | OpenAI 兼容 | `https://api.ai21.com/studio/v1`                          |
| 国际 | SambaNova             | OpenAI 兼容 | `https://api.sambanova.ai/v1`                             |
| 国际 | xAI Grok              | OpenAI 兼容 | `https://api.x.ai/v1`                                     |
| 国际 | Mistral AI            | OpenAI 兼容 | `https://api.mistral.ai/v1`                               |
| 国际 | Groq                  | OpenAI 兼容 | `https://api.groq.com/openai/v1`                          |
| 国际 | OpenRouter            | OpenAI 兼容 | `https://openrouter.ai/api/v1`                            |
| 国际 | Perplexity            | OpenAI 兼容 | `https://api.perplexity.ai`                               |
| 聚合 | Agnes AI              | OpenAI 兼容 | `https://apihub.agnes-ai.com/v1`                          |
| 聚合 | OpenCode Zen          | OpenAI 兼容 | `https://opencode.ai/inference/openai/v1`                 |
| 聚合 | Together AI           | OpenAI 兼容 | `https://api.together.xyz/v1`                             |
| 聚合 | Fireworks AI          | OpenAI 兼容 | `https://api.fireworks.ai/inference/v1`                   |
| 聚合 | Deep Infra            | OpenAI 兼容 | `https://api.deepinfra.com/v1/openai`                     |
| 聚合 | Novita AI             | OpenAI 兼容 | `https://api.novita.ai/openai`                            |
| 聚合 | Hugging Face Router   | OpenAI 兼容 | `https://router.huggingface.co/v1`                        |
| 聚合 | 302.AI                | OpenAI 兼容 | `https://api.302.ai/v1`                                   |
| 聚合 | ZenMux                | OpenAI 兼容 | `https://zenmux.ai/api/v1`                                |
| 内置 | Cloudflare Workers AI | Workers AI  | 无需配置，走 Binding                                      |

另有「自定义连接」，支持本地 Ollama / LM Studio 或公司网关，允许不填 API Key。

### Thinking Config

预设会带出默认思考参数，模型级可覆盖：

```typescript
// 布尔类型（阿里、硅基流动、百度）
{
  "paramFormat": "boolean",
  "paramName": "enable_thinking",
  "enabledValue": true,
  "disabledValue": false
}

// 对象类型（腾讯、字节、智谱、月之暗面、DeepSeek、Anthropic、MiniMax、xAI）
{
  "paramFormat": "object",
  "paramName": "thinking",
  "nestedKey": "type",
  "enabledValue": "enabled",
  "disabledValue": "disabled"
}

// 字符串类型（OpenAI o 系列）
{
  "paramFormat": "string",
  "paramName": "reasoning_effort",
  "enabledValue": "medium",
  "disabledValue": "low"
}
```

### 供应商管理功能

- **连接预设**：填 Key → 测试连接 → 获取模型列表 → 勾选导入
- **models.dev 目录**：供应商页可搜索 296 家可直连供应商（含约 269 家未内置预设的厂商），选中后按 npm 推断协议、填入官方 Base URL 与文档链接，再走同一连接流程
  - 目录来自 models.dev 快照（运行时 D1 优先、内置快照兜底），点「拉取 models.dev 快照」刷新；含 `${}` 占位符或无可直连端点的厂商（如 Cloudflare Workers AI、专用 SDK）不进目录
  - 快照保留全量 provider 元数据 + 白名单模型明细（约 0.64MB），非白名单厂商的模型元数据在连接后由 `/models` 实时响应兜底
- **自定义连接**：Base URL + 协议 + 可选 Key + 可选请求头
- **刷新目录**：重新拉取供应商 `/models`
- **删除连接**：有模型时需二次确认并选择同时删除模型
- **默认连接**：新建模型时优先预选
- 密钥只存加密密文，接口只返回 `hasApiKey` / `hasHeaders`

---

## AI 对话系统

### 功能介绍

全新的 AI 对话页面，提供现代化的聊天体验：

- **WebSocket 流式响应**：实时打字效果，无需等待完整回复
- **会话管理**：创建、切换、删除多个对话会话
- **RAG 集成**：基于用户存储的文件内容进行智能问答
- **Markdown 渲染**：支持代码高亮、表格、列表等格式
- **源文件引用**：回答中引用相关文件，可点击跳转
- **推理内容显示**：支持显示模型的思考过程（DeepSeek R1、智谱 GLM 等）
- **工具调用显示**：显示 AI 调用的工具和结果
- **写操作确认**：敏感操作展示确认卡片
- **会话内切换模型**：下拉列出全部已配置模型（含已停用），切换结果写回会话；切换时在 system 里注入「本会话已换模型，延续上文」提示，避免新模型重复追问
- **每条回复标注模型与用量**：消息 metadata 携带模型名、输入/输出/总 token、耗时、工具调用数，刷新后由 `ai_chat_messages` 审计行恢复
- **上下文文件常驻**：用户消息的引用文件以 `metadata.mentionedFiles` 随消息持久化，刷新后仍显示引用标签
- **直接粘贴/拖入文件**：输入框粘贴或拖入本地文件会走预签名上传，成功后自动加入本轮上下文
- **首字等待过渡**：发送后到首个 token 之间显示「模型正在准备回复…」占位气泡，不再像卡死

### 全局悬浮聊天组件

页面右下角悬浮按钮：

- **位置**：页面右下角悬浮按钮
- **功能**：
  - 快速发起 AI 对话
  - 会话列表切换
  - 抽屉式聊天面板
  - 支持最小化/展开

### 使用方式

1. 访问 `/ai-chat` 页面（或点击导航栏「AI 对话」）
2. 或点击页面右下角悬浮按钮打开聊天面板
3. 直接输入问题开始对话
4. 系统自动搜索相关文件并基于文件内容回答

### 支持的提问类型

```
"我的项目里有哪些配置文件？"
"帮我总结一下上周的会议记录"
"找到所有包含 'API' 关键字的代码文件"
"这张图片里是什么？"
"帮我创建一个 README.md 文件"
"把这些文件移动到项目文件夹"
```

### RAG 工作原理

```
用户提问 → 向量搜索相关文件 → 组装上下文 → 发送给 AI 模型 → 流式返回答案
                                                    ↓
                                              引用来源文件
```

---

## Agent 运行时

### 架构概述

v3.2.0 由 `OSSShelfAgent`（Cloudflare Agents SDK `AIChatAgent` + Durable Object）承载，`streamText` 驱动 ReAct 循环（Reason → Act → Observe → Reason...），实现多轮推理和链式工具调用：

```
┌─────────────────────────────────────────────────────────────┐
│                    ReAct 循环                                │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌──────────┐    ┌──────────┐    ┌──────────┐              │
│  │  Reason  │───→│   Act    │───→│ Observe  │──┐           │
│  │  (推理)  │    │  (行动)  │    │  (观察)  │  │           │
│  └──────────┘    └──────────┘    └──────────┘  │           │
│       ↑                                          │           │
│       └──────────────────────────────────────────┘           │
│                                                              │
│  循环条件：                                                   │
│  - 工具调用次数 < 最大限制（默认 20）                          │
│  - 无重复调用                                                 │
│  - 有效信息轮 < 最大空转轮数（默认 3）                         │
│                                                              │
└─────────────────────────────────────────────────────────────┘
```

### 核心特性

#### 1. 智能意图识别

系统自动识别用户意图，精准选择工具：

| 意图类型       | 特征                   | 工具选择                       |
| -------------- | ---------------------- | ------------------------------ |
| **搜索类**     | 提到文件名/内容关键词  | search_files                   |
| **过滤类**     | 只说文件类型/属性      | filter_files                   |
| **标签类**     | 提到标签               | search_by_tag                  |
| **视觉类**     | 涉及图片外观/场景/描述 | filter_files → analyze_image   |
| **内容理解类** | 想了解文件内容         | read_file_text / analyze_image |
| **统计类**     | 问存储/文件数量        | get_storage_stats              |
| **操作类**     | 创建/编辑/删除文件     | 对应写操作工具                 |

#### 2. 链式推理

工具结果中的 `_next_actions` 字段驱动 Agent 自主规划下一步：

```typescript
// 工具返回示例
{
  "files": [...],
  "total": 10,
  "_next_actions": [
    "如果用户想了解具体内容，可以调用 read_file_text",
    "如果是图片文件，可以调用 analyze_image"
  ]
}
```

#### 3. 视觉意图检测

当用户需求涉及图片视觉内容时，自动触发视觉分析链路：

```typescript
// 视觉意图模式匹配
const VISUAL_INTENT_PATTERNS = [
  /描述|外观|颜色|样子|长什么/,
  /照片|图片.*(找|搜|看)/,
  /describe|appearance|look like/i,
  /find.*photo|find.*image/i,
];
```

**标准流程**：

1. 调用 `filter_files(mimeTypePrefix="image/")` 获取图片候选集
2. 对每张候选图片调用 `analyze_image`
3. 根据视觉描述结果筛选，汇报符合条件的图片

#### 4. 循环防护机制

- **调用签名去重**：相同工具+相同参数的调用自动跳过
- **空转检测**：连续 N 轮无有效新信息自动退出
- **次数限制**：单次响应最大 20 次工具调用（可配置）

#### 5. 写操作确认

敏感操作（删除、移动、权限变更等）需用户确认后执行：

```
用户请求删除文件
       ↓
Agent 调用 delete_file 工具（needsApproval）
       ↓
Durable Object 暂停该轮，向客户端推送 approval-requested
       ↓
前端展示确认卡片
       ↓
用户点击"确认执行"
       ↓
addToolApprovalResponse({ id, approved: true })
       ↓
同一轮继续执行工具
```

### 流式消息格式

运行时输出 AI SDK v7 `UIMessage` 流，前端由 `useAgentChat` 消费，并通过 `mapUIMessages` 映射为 UI 结构：

- `text` / `reasoning`：正文与推理内容
- `tool-*`：工具调用及其 `state`（`output-available` / `approval-requested` / `output-denied` 等）
- `data-plan` / `data-sources`：执行计划与引用来源

不再使用自研 SSE 事件协议。

### 推理内容支持

以下模型支持显示推理内容：

| 厂商     | 模型              | 说明               |
| -------- | ----------------- | ------------------ |
| DeepSeek | R1 系列           | 显示完整推理过程   |
| 智谱     | GLM-4.5/4.6/4.7/5 | 支持 thinking 模式 |
| 阿里     | QwQ 系列          | 显示推理过程       |

---

## 智能工具集

当前提供 **80+ 个智能工具**（以 `TOOL_DEFINITIONS` 为准），分为 13 个功能模块：

### 工具模块总览

| 模块          | 工具数 | 功能描述                                         |
| ------------- | ------ | ------------------------------------------------ |
| 🔍 搜索与发现 | 7      | 文件搜索、过滤、标签搜索、重复检测、文件详情     |
| 📄 内容理解   | 7      | 文件读取、图片分析、文件对比、元数据提取         |
| 📂 目录导航   | 7      | 文件夹浏览、目录树、最近文件、收藏文件、存储概览 |
| 📊 统计分析   | 5      | 存储统计、活动统计、配额信息、文件分布           |
| 📁 文件操作   | 15     | 创建、编辑、重命名、移动、复制、删除等           |
| 🏷️ 标签管理   | 7      | 添加/移除标签、合并标签、自动打标签、标签管理    |
| 🔗 分享链接   | 8      | 创建分享、直链、上传链接、分享管理               |
| 📜 版本管理   | 4      | 版本查看、恢复、对比、保留策略                   |
| 📝 笔记备注   | 5      | 添加/获取/更新/删除/搜索笔记                     |
| 🔐 权限管理   | 6      | 权限查看、授权、撤销、用户组管理                 |
| 💾 存储管理   | 8      | 存储桶管理、文件迁移、存储分析                   |
| ⚙️ 系统管理   | 11     | 用户配置、API Key、Webhook、审计日志、FAQ        |
| 🤖 AI 增强    | 5      | AI 摘要、AI 标签、向量索引、RAG 问答             |

### 详细工具列表

#### 🔍 搜索与发现（7 个）

| 工具名称            | 功能           | 参数                                        |
| ------------------- | -------------- | ------------------------------------------- |
| `search_files`      | 关键词搜索文件 | query, limit, mimeType                      |
| `filter_files`      | 按条件过滤文件 | mimeTypePrefix, minSize, maxSize, dateRange |
| `search_by_tag`     | 按标签搜索     | tagNames, matchAll                          |
| `search_duplicates` | 查找重复文件   | -                                           |
| `smart_search`      | 智能语义搜索   | query, limit                                |
| `get_similar_files` | 获取相似文件   | fileId, limit                               |
| `get_file_details`  | 获取文件详情   | fileId                                      |

#### 📄 内容理解与分析（7 个）

| 工具名称           | 功能             | 参数                       |
| ------------------ | ---------------- | -------------------------- |
| `read_file_text`   | 读取文本文件内容 | fileId, startLine, endLine |
| `analyze_image`    | 分析图片内容     | fileId, question           |
| `compare_files`    | 对比两个文件     | fileId1, fileId2           |
| `extract_metadata` | 提取文件元数据   | fileId                     |
| `generate_summary` | 生成文件摘要     | fileId                     |
| `generate_tags`    | 生成文件标签     | fileId                     |
| `content_preview`  | 内容预览         | fileId, maxLength          |

#### 📂 目录导航（7 个）

| 工具名称               | 功能           | 参数                        |
| ---------------------- | -------------- | --------------------------- |
| `navigate_path`        | 导航到指定路径 | path                        |
| `list_folder`          | 列出文件夹内容 | folderId, sortBy, sortOrder |
| `get_recent_files`     | 获取最近文件   | limit, mimeType             |
| `get_starred_files`    | 获取收藏文件   | limit                       |
| `get_parent_chain`     | 获取父级路径链 | fileId                      |
| `get_folder_tree`      | 获取目录树     | folderId, depth             |
| `get_storage_overview` | 获取存储概览   | -                           |

#### 📊 统计与分析（5 个）

| 工具名称                     | 功能             | 参数 |
| ---------------------------- | ---------------- | ---- |
| `get_storage_stats`          | 获取存储统计     | -    |
| `get_activity_stats`         | 获取活动统计     | days |
| `get_user_quota_info`        | 获取用户配额     | -    |
| `get_file_type_distribution` | 获取文件类型分布 | -    |
| `get_sharing_stats`          | 获取分享统计     | -    |

#### 📁 文件操作（15 个）⭐ 写操作

| 工具名称                    | 功能           | 需确认 |
| --------------------------- | -------------- | ------ |
| `create_text_file`          | 创建文本文件   | ✅     |
| `create_code_file`          | 创建代码文件   | ✅     |
| `create_file_from_template` | 从模板创建文件 | ✅     |
| `edit_file_content`         | 编辑文件内容   | ✅     |
| `append_to_file`            | 追加内容到文件 | ✅     |
| `find_and_replace`          | 查找替换       | ✅     |
| `rename_file`               | 重命名文件     | ✅     |
| `move_file`                 | 移动文件       | ✅     |
| `copy_file`                 | 复制文件       | ✅     |
| `delete_file`               | 删除文件       | ✅     |
| `restore_file`              | 恢复文件       | ✅     |
| `create_folder`             | 创建文件夹     | ✅     |
| `batch_rename`              | 批量重命名     | ✅     |
| `star_file`                 | 收藏文件       | ✅     |
| `unstar_file`               | 取消收藏       | ✅     |

#### 🏷️ 标签管理（7 个）

| 工具名称                       | 功能                   | 需确认 |
| ------------------------------ | ---------------------- | ------ |
| `add_tag`                      | 添加标签               | ✅     |
| `remove_tag`                   | 移除标签               | ✅     |
| `get_file_tags`                | 获取文件标签           | ❌     |
| `list_all_tags_for_management` | 列出所有标签（管理用） | ❌     |
| `merge_tags`                   | 合并标签               | ✅     |
| `auto_tag_files`               | 自动打标签             | ✅     |
| `tag_folder`                   | 为文件夹打标签         | ✅     |

#### 🔗 分享链接（8 个）

| 工具名称                        | 功能         | 需确认 |
| ------------------------------- | ------------ | ------ |
| `create_share_link`             | 创建分享链接 | ✅     |
| `list_shares`                   | 列出分享     | ❌     |
| `update_share_settings`         | 更新分享设置 | ✅     |
| `revoke_share`                  | 撤销分享     | ✅     |
| `get_share_stats`               | 获取分享详情 | ❌     |
| `create_direct_link`            | 创建直链     | ✅     |
| `revoke_direct_link`            | 撤销直链     | ✅     |
| `create_upload_link_for_folder` | 创建上传链接 | ✅     |

#### 📜 版本管理（4 个）

| 工具名称                | 功能         | 需确认 |
| ----------------------- | ------------ | ------ |
| `get_file_versions`     | 获取版本列表 | ❌     |
| `restore_version`       | 恢复版本     | ✅     |
| `compare_versions`      | 对比版本     | ❌     |
| `set_version_retention` | 设置保留策略 | ✅     |

#### 📝 笔记备注（5 个）

| 工具名称       | 功能         | 需确认 |
| -------------- | ------------ | ------ |
| `add_note`     | 添加笔记     | ✅     |
| `get_notes`    | 获取笔记列表 | ❌     |
| `update_note`  | 更新笔记     | ✅     |
| `delete_note`  | 删除笔记     | ✅     |
| `search_notes` | 搜索笔记     | ❌     |

#### 🔐 权限管理（6 个）

| 工具名称                  | 功能         | 需确认 |
| ------------------------- | ------------ | ------ |
| `get_file_permissions`    | 获取权限     | ❌     |
| `grant_permission`        | 授权         | ✅     |
| `revoke_permission`       | 撤销权限     | ✅     |
| `set_folder_access_level` | 设置访问级别 | ✅     |
| `list_user_groups`        | 列出用户组   | ❌     |
| `manage_group_members`    | 管理组成员   | ✅     |

#### 💾 存储管理（8 个）

| 工具名称                  | 功能           | 需确认 |
| ------------------------- | -------------- | ------ |
| `get_storage_usage`       | 获取存储使用   | ❌     |
| `get_large_files`         | 获取大文件     | ❌     |
| `get_folder_sizes`        | 获取文件夹大小 | ❌     |
| `get_cleanup_suggestions` | 清理建议       | ❌     |
| `list_buckets`            | 列出存储桶     | ❌     |
| `get_bucket_info`         | 获取存储桶信息 | ❌     |
| `set_default_bucket`      | 设置默认桶     | ✅     |
| `migrate_file_to_bucket`  | 迁移文件       | ✅     |

#### ⚙️ 系统管理（11 个）

| 工具名称            | 功能         | 需确认 |
| ------------------- | ------------ | ------ |
| `get_system_status` | 系统状态     | ❌     |
| `get_help`          | 获取帮助     | ❌     |
| `get_version_info`  | 版本信息     | ❌     |
| `get_user_profile`  | 用户配置     | ❌     |
| `list_api_keys`     | 列出 API Key | ❌     |
| `create_api_key`    | 创建 API Key | ✅     |
| `revoke_api_key`    | 撤销 API Key | ✅     |
| `list_webhooks`     | 列出 Webhook | ❌     |
| `create_webhook`    | 创建 Webhook | ✅     |
| `get_audit_logs`    | 审计日志     | ❌     |

#### 🤖 AI 增强（5 个）

| 工具名称               | 功能           | 需确认 |
| ---------------------- | -------------- | ------ |
| `trigger_ai_summary`   | 触发 AI 摘要   | ❌     |
| `trigger_ai_tags`      | 触发 AI 标签   | ❌     |
| `rebuild_vector_index` | 重建向量索引   | ❌     |
| `ask_rag_question`     | RAG 问答       | ❌     |
| `smart_rename_suggest` | 智能重命名建议 | ❌     |

---

## AI 文件处理功能

### 1️⃣ 文件摘要生成

**功能**：为文件自动生成内容摘要

**支持的文件类型**：

- 代码文件（JS、TS、Python、Java、Go 等）
- 配置文件（JSON、YAML、XML、INI 等）
- Markdown、TXT、CSV 等纯文本文件
- PDF、DOCX、PPTX、XLSX：服务端抽取正文后摘要；DOCX/PPTX 内嵌图片按原位置插入图片描述，避免图文错位
- PDF 优先用 Workers AI `toMarkdown` 解析（能处理中文 PDF 的 CID/hex 文本层），转换失败或超限时回退本地文本层抽取
- PDF 额外走原生输入：摘要模型声明支持 `pdf` 模态时，直接把 PDF 作为文件内容发送，不依赖文本层
- 音频/视频：先转写为文本再摘要；不再有最小字符数限制，短文件也会生成摘要
- 摘要请求会带上文件名，正文送入前按 `ai.summary.max_chars`（默认 8000 字符）截断
- 文件体积上限：文档/文本/PDF/音视频统一受 `ai.summary.max_file_bytes`（默认 30MB）控制；图片视觉上限为 `ai.tool.max_image_size_bytes`，音视频转写上限为 `ai.transcription.max_file_size_bytes`，均可在 AI 系统配置中调整
- 摘要/标签/OCR/转写更新后，已建过索引的文件会自动重新入队索引；向量索引详情弹窗支持单文件「重新索引」
- 编辑文件内容会清空摘要/标签/OCR/转写与索引标记并删除旧向量，避免派生素材继续描述旧内容；从回收站恢复的文件会自动重新入队索引
- 摘要 KV 缓存键包含文件 hash、模型 ID 与提示词；切换摘要模型或修改提示词后立即生效，无需等待缓存过期

**使用方式**：

- 单个文件：右键菜单 →「AI 摘要」
- 批量处理：AI 设置 → 索引与处理 →「批量生成摘要」
- 重建缓存：AI 设置 → 索引与处理 →「重建全部摘要」（跳过 KV 缓存，走队列重跑）
- 文件页勾选文件/文件夹 → 选择条「AI摘要」：选中文件夹会逐级穿透，对其中所有文件生成摘要
- AI 对话中：直接说"帮我总结这个文件"

**输出示例**：

```
这是一个 React 组件，实现了用户登录表单功能。
包含邮箱/密码输入框、记住我选项、登录按钮。
使用了 Formik 进行表单管理，Yup 进行验证。
```

### 2️⃣ 图片智能描述 + 标签

**功能**：

- **图片描述**：识别图片中的文字、场景、物体等，生成自然语言描述
- **图片标签**：自动分类并生成标签（如：风景、人物、文档等）

**使用的模型**：

- 描述：vision 模型，默认 Llama 4 Scout
- 标签：同一 vision 模型（标签与描述各调一次）

> Workers AI 视觉请求统一走 chat `messages` + `image_url`（后台组件、通用文本与探测由 `@socle/adapters` 组装，Agent 主链路由 AI SDK 组装），不按模型 ID 做分支。已实测可用：llama-4-scout、qwen3.8、mistral-small、llama-3.2-11b-vision；moondream3.1 的 chat 接口不可用（非流式恒返回空、任务式接口需流式），当前不支持。输入格式不匹配时模型不会报错，只会忽略图片返回空内容，因此保存图片描述/标签模型、修改默认视觉模型、模型「测试」都会用内置纯红 PNG 做一次真实图片探测；需接受许可的模型（llama-3.2-11b-vision）必须先发一次 `{"prompt":"agree"}`；已下线模型（如 llava-1.5）返回明确的「模型已下线」错误。图片超过 `ai.tool.max_image_size_bytes`（默认 5MB）时在发送前明确失败；视觉请求使用独立超时 `ai.request.vision_timeout_ms`（默认 120 秒）。

**使用方式**：

- 单个图片：右键菜单 →「AI 描述」或「AI 标签」
- 批量处理：AI 设置 → 索引与处理 →「批量生成标签」
- AI 对话中：直接说"分析这张图片"

### 2️⃣.5 图片 OCR（文字提取）

**功能**：提取图片中的文字，写入 `files.ocr_text`，并由 `buildFileTextForVector` 拼进检索文本（FTS + 向量）。

**使用方式**：文件详情 →「图片文字（OCR）」→「提取文字」。

**约束**：

- 仅支持 `image/*`，复用视觉模型与 `ai.tool.max_image_size_bytes`（默认 5MB）；
- 结果缓存于 `files.ocr_text`，重复调用直接返回，不重复计费；重新提取会触发 `invalidateAsset(reason='ocr')`；
- 当前为手动触发；上传解析中的 `policy.ocr` 自动链路尚未接入。

### 2️⃣.6 音视频转写

**功能**：用 Workers AI Whisper（`@cf/openai/whisper`）转写音频/视频语音，写入 `files.transcript_text`，并拼入检索文本。

**使用方式**：文件详情 →「音视频转写」→「开始转写」。

**约束**：

- 仅支持 `audio/*`、`video/*`；体积上限 `ai.transcription.max_file_size_bytes`（默认 25MB）；
- 音频/视频均可进一步生成摘要（转写文本 → 摘要）；
- 模型 ID 可由 `ai.default_model.transcription` 覆盖；调用经 `transcribeAudio()` 统一预扣配额与记账；
- Workers AI 必须可用（`env.AI`），否则返回明确配置错误；
- 结果缓存于 `files.transcript_text`，重复调用直接返回。

### 3️⃣ 语义搜索

**功能**：基于文件内容的语义相似度搜索，而非简单的关键词匹配

**工作流程**：

```
文件上传 → 提取文本 → 向量化 → 存入 Vectorize
                                        ↓
用户搜索 → 查询向量化 → 相似度匹配 → 返回结果
```

**优势**：

- 支持自然语言查询（如"找关于用户认证的代码"）
- 跨语言搜索
- 语义理解（同义词、概念关联）

**使用方式**：

- 批量索引：AI 设置 → 索引与处理 →「一键生成索引」
- 搜索：文件列表页面的搜索栏切换到「语义搜索」
- AI 对话中：直接提问，系统自动使用语义搜索

### 4️⃣ 智能重命名

**功能**：根据文件内容智能推荐文件名

**使用方式**：

- 已有文件：右键菜单 →「智能重命名」
- 新建文件：创建文件对话框中的「AI 命名」选项
- AI 对话中：直接说"帮我重命名这个文件"

**输出示例**：

```
原文件名: untitled.js
建议名称:
1. UserLoginForm.jsx
2. LoginFormComponent.tsx
3. AuthLoginPage.js
```

---

## 多模型支持

### Workers AI 模型目录（实时同步）

「AI 配置 → 可用模型」标签页不再维护写死的模型清单，改为读取 Cloudflare 官方接口：

```http
GET /api/ai-config/workers-ai/models?refresh=1
```

- 配置 `CF_ACCOUNT_ID` + `CF_API_TOKEN`（Worker 运行时变量，权限 Workers AI Read）后为 `source=live`，缓存 6 小时，可手动强制刷新。
- GitHub Actions 部署时工作流会把 `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` 注入为 Worker 的 `CF_ACCOUNT_ID` / `CF_API_TOKEN`；如配置了仅含 `Workers AI:Read` 的 `CF_API_TOKEN` Secret，则优先使用它。直接使用 `wrangler deploy` 时请通过 `wrangler secret put` 配置（默认会清理配置里不存在的 Dashboard 普通变量）。
- 未配置或同步失败时回退到内置兜底清单（`source=fallback`），页面会显示原因、缺失变量名与配置指引。
- 目录按 `result_info` 完整翻页（per_page=50，最多 20 页）并去重；只保留对话/视觉/向量三类模型，生图、语音、转写、重排等会过滤，已弃用模型按 Cloudflare 默认不返回。
- 模型 ID 必须是 `@cf/<author>/<model>`、`<author>/<model>` 或 `dynamic/<route>`；UUID 等内部 ID 会被过滤，保存/激活时也会校验并给出明确错误。
- 卡片展示模型参数（`properties`，如 context_window / max_output_tokens）与官方返回的价格字段；未返回价格时按 Workers AI 统一计费说明展示。
- 支持按名称 / ID / 描述搜索，并可一键启用；启用时按模型类型写入能力（chat / vision / embedding）。

### 第三方供应商（供应商优先）

供应商连接与模型分开管理：

- `ai_providers` 存连接：协议（OpenAI 兼容 / Anthropic）、Base URL、加密 API Key、自定义请求头；
- 一个供应商连接可挂多个模型，共用同一份 Key；
- 「供应商」页选择预设（DeepSeek / OpenAI / Anthropic / Google / 硅基流动 / Kimi / 智谱 / 通义 / 火山 / MiniMax / NVIDIA / Together / OpenRouter 等 40 项），填 Key 后点「获取模型列表」，勾选导入；
- 模型元数据（上下文、最大输出、价格、视觉/工具/思考）来自随代码发布的 models.dev 精简快照，可用 `pnpm --filter api models:sync` 更新；
- Anthropic 走原生 Messages 协议，MiniMax 走其 Anthropic 兼容端点；其余预设走 OpenAI 兼容协议。

删除供应商时，如果其下仍有模型会返回 409；选择「同时删除模型」才会级联删除。

### 模型能力

| 能力               | 说明       | 适用功能                   |
| ------------------ | ---------- | -------------------------- |
| `chat`             | 文本对话   | 摘要生成、智能重命名、对话 |
| `vision`           | 图片理解   | 图片描述、图片标签         |
| `embedding`        | 文本向量化 | 语义搜索                   |
| `function_calling` | 工具调用   | Agent 运行时               |

---

## AI 配置中心

### 访问位置

导航至 `/ai-settings` 或点击导航栏「AI 配置」

### 标签页功能

#### 🔌 供应商（Providers 标签）

- 预设卡片：显示已连接状态、模型数量、协议、文档入口
- 连接弹窗：Base URL + API Key + 测试连接 + 获取模型列表
- 模型列表支持搜索、仅看未添加、全选、批量导入
- 顶部「模型元数据目录」卡片可拉取 models.dev 运行时快照，或恢复代码内置快照；拉取后只影响之后导入/新建模型
- Workers AI 作为内置供应商单独展示，保留实时目录、搜索和一键启用

#### 📋 模型管理（Models 标签）

- **添加模型**：选供应商 + 模型 ID，Endpoint/Key 不再重复填写
- **编辑模型**：修改名称、能力、温度、提示词、思考参数
- **删除模型**：移除不需要的模型
- **激活模型**：设置当前使用的默认模型
- **测试连接**：发送测试消息验证可用性
- 卡片展示上下文、最大输出、价格和元数据来源

#### 🧩 功能模型（Feature 标签）

为不同 AI 功能选择专用模型，选项来自已添加模型、Workers AI 目录与全局回退模型，并标注输入模态：

| 功能       | 可选模型范围 | 说明                                       |
| ---------- | ------------ | ------------------------------------------ |
| 文件摘要   | chat 模型    | 推荐大参数模型；声明 `pdf` 模态可原生读 PDF |
| 图片描述   | vision 模型  | 必须支持图片理解                           |
| 图片标签   | vision 模型  | 与描述各调用一次                           |
| OCR        | vision 模型  | 留空回退图片描述模型、默认视觉模型         |
| 智能重命名 | chat 模型    | 推荐轻量快速模型                           |

#### 🎯 索引与处理（Index 标签）

- 「批量生成摘要 / 批量生成标签 / 一键索引」入口
- 「重建全部摘要」：不筛选已有摘要，全部可抽取文件跳过缓存重新入队
- 任务状态与处理总览

#### 📊 向量库（Vectors 标签）

查看和管理向量索引：

- 已索引文件列表（分页显示）
- 文件名、类型、大小、索引时间
- 摘要生成状态
- 单个删除向量索引

#### 📈 任务中心（Tasks 标签）

统一显示所有任务状态：

- 索引任务状态
- 摘要生成任务状态
- 标签生成任务状态
- 文件处理总览统计

#### ⚙️ 系统配置（Advanced 标签）

- 左侧分组导航 + 搜索，行式表单项
- 数值项带 min/max/step/单位并做校验；提示词使用多行文本
- 修改项显示「已修改」标记并可单项重置
- 只读参数折叠在底部
- 配置对全部用户生效；功能级模型仍在「索引与处理」中设置

---

## 功能级模型配置

### 配置说明

可以为每个 AI 功能单独指定使用的模型，实现精细化控制：

**配置优先级**：

```
功能级模型 > 用户默认活跃模型 > Workers AI 默认模型
```

### 能力限制

选择模型时会根据功能需求进行过滤：

| 功能       | 要求的能力 | 可选模型示例                          |
| ---------- | ---------- | ------------------------------------- |
| 文件摘要   | `chat`     | Llama 3.1 8B, DeepSeek 32B, GPT-4o    |
| 图片描述   | `vision`   | Llama 4 Scout, Qwen3.8, GPT-4 Vision  |
| 图片标签   | `vision`   | Llama 4 Scout, Qwen3.8                |
| 智能重命名 | `chat`     | Llama 3.1 8B, Qwen 14B, GPT-4o        |

### 配置方法

1. 进入 AI 设置 → 索引与处理
2. 找到「功能模型配置」区域
3. 为每个功能选择模型（或留空使用默认）
4. 选择后自动保存

---

## AI 系统配置

v2.3.0 AI 系统配置功能，支持细粒度的 AI 参数调整。

### 配置分类

| 分类         | 说明                      | 配置项                                                                     |
| ------------ | ------------------------- | -------------------------------------------------------------------------- |
| 全局回退模型 | 未指定功能模型时使用      | `ai.default_model.chat` / `.vision` / `.embedding`                         |
| 模型参数     | 模型调用默认值            | `ai.model.temperature`                                                     |
| Agent 配置   | 单轮推理预算              | `ai.agent.max_steps` / `ai.agent.max_context_tokens`                       |
| 工具配置     | 内容读取限制              | `ai.tool.max_image_size_bytes` / `text_chunk_size` / `max_result_bytes`    |
| 功能开关     | 上传后自动处理、向量索引  | `ai.feature.auto_process_enabled` / `vector_index_enabled`                 |
| RAG 配置     | 检索重排                  | `ai.rag.rerank_enabled`                                                    |
| 重试与超时   | 重试次数、超时            | `ai.request.max_retries` / `timeout_ms`                                    |
| 配额与限流   | 日 Token/请求、每分钟请求 | `ai.quota.daily_tokens` / `daily_requests` / `ai.rate.requests_per_minute` |
| 提示词模板   | 摘要提示词                | `ai.summary.prompt.default` / `.code` / `.markdown` / `.data`              |

### 配置项示例

| 配置 Key                      | 默认值                                      |
| ----------------------------- | ------------------------------------------- |
| `ai.default_model.chat`       | `@cf/meta/llama-3.1-8b-instruct`            |
| `ai.default_model.vision`     | `@cf/meta/llama-4-scout-17b-16e-instruct`   |
| `ai.default_model.embedding`  | `@cf/baai/bge-m3`                           |
| `ai.model.temperature`        | `0.7`                                       |
| `ai.agent.max_steps`          | `20`                                        |
| `ai.agent.max_context_tokens` | `100000`                                    |
| `ai.quota.daily_tokens`       | `200000`                         |
| `ai.quota.daily_requests`     | `200`                            |
| `ai.rate.requests_per_minute` | `20`                             |

### 配置方法

1. 进入 AI 设置 →「系统配置」
2. 用左侧分组或顶部搜索定位配置项
3. 数值项失焦或按 Enter 保存，开关即时保存，提示词支持多行
4. 修改项会显示「已修改」，可单项重置为默认值
5. 只读参数折叠在底部；配置对全部用户生效

功能级模型（摘要 / 图片描述 / 图片标签 / 重命名）在「索引与处理」页设置，不再出现在系统配置里。

---

## 批量操作

### 一键摘要

**功能**：为所有未摘要的文本/代码、PDF、Office（docx/pptx/xlsx）、音频与视频生成摘要；Office 内嵌图片会先由视觉模型生成描述并按原位置写入正文，图片文件通过标签任务生成描述。音频/视频读取音轨转写为文本后再概括。批量摘要会按文件类型自动分流，不再设置最小字符数；文件体积上限由 `ai.summary.max_file_bytes` 等系统配置控制。

**优化项**：

- ✅ 支持取消操作
- ✅ 单文件超时 30 秒
- ✅ 连续错误 10 次终止
- ✅ 并发数 3
- ✅ 实时进度反馈

**API**：

```http
POST /api/ai/summarize/batch   # 启动任务（跳过已有摘要）
POST /api/ai/summarize/rebuild # 重建全部摘要（跳过 KV 缓存）
GET  /api/ai/summarize/task    # 查询状态
DELETE /api/ai/summarize/batch # 取消任务
```

### 一键标签+描述

**功能**：为所有未处理的图片生成标签和描述

**优化项**：

- ✅ 支持取消操作
- ✅ 单图片超时 60 秒
- ✅ 连续错误 10 次终止
- ✅ 并发数 3
- ✅ 实时进度反馈

**API**：

```http
POST /api/ai/tags/batch   # 启动任务（跳过已生成标签的图片）
POST /api/ai/tags/rebuild # 重建全部图片标签与描述
GET  /api/ai/tags/task    # 查询状态
DELETE /api/ai/tags/batch # 取消任务
```

### 一键索引

**功能**：为所有未索引的文件建立向量索引

**优化项**：

- ✅ 支持取消操作
- ✅ 单文件超时 60 秒
- ✅ 连续错误 10 次终止
- ✅ 并发数 3
- ✅ 实时进度反馈

**API**：

```http
POST /api/ai/index/all    # 索引所有未索引文件
GET  /api/ai/index/status # 查询状态
DELETE /api/ai/index/task # 取消任务
```

---

## 向量库管理

### 功能列表

- **查看已索引文件**：分页显示所有已建立向量索引的文件（含真实分块数与文本长度）
- **文件信息展示**：文件名、类型、大小、索引时间、摘要状态
- **搜索过滤**：按文件名搜索
- **删除索引**：单条删除
- **批量删除**：勾选多个文件后批量删除
- **清空向量库**：一键清空全部索引（不删除源文件）

### 使用方式

1. 进入 AI 设置 → 向量库
2. 查看已索引文件列表
3. 可搜索过滤、勾选多个文件批量删除，或清空整个向量库
4. 点击删除按钮移除单个索引

### API 接口

```http
GET    /api/ai/index/vectors              # 获取向量索引列表
POST   /api/ai/index/vectors/batch-delete # 批量删除（最多 200）
DELETE /api/ai/index/vectors/all          # 清空全部
DELETE /api/ai/index/:fileId              # 删除单个文件索引
GET    /api/ai/index/sample/:fileId       # 获取文件索引样本
```

---

## 移动端支持

### 导航入口

**底部导航栏**：

- 新增「AI 对话」入口（替换原「分享」）

**更多菜单**：

- 新增「AI 配置」入口

### 页面适配

**AIChat 页面**：

- 侧边栏默认隐藏，点击按钮展开
- 抽屉式侧边栏带遮罩层
- 顶部栏紧凑化
- 消息列表响应式间距

**AISettings 页面**：

- 表单布局自适应
- 模型卡片堆叠排列
- 操作按钮触控友好
- 标签页横向滚动

---

## 技术架构

### 目录结构

```
apps/api/src/lib/ai/
├── types.ts                    # 类型定义
├── modelService.ts             # 模型配置读取（D1）
├── modelRuntime.ts             # AI SDK 模型运行时（仅主 Agent 流式 / 配置解析）
├── socleRuntime.ts             # Socle 后台运行时（组件：摘要/图片/OCR/重命名/转写/子代理；内核：completeText 通用文本与 PDF 摘要）
├── socleProbe.ts               # 模型测试 / 视觉探测 / 批量探测经 Socle 内核直调
├── socleEmbed.ts               # 向量化经 Socle embed 执行器
├── ossshelfComponents.ts       # ossshelf-ai 声明式组件 manifest 加载校验
├── ossshelf-ai/                # 组件 manifest 副本（与 Socle component-packages/ossshelf-ai 同源）
├── toolAdapter.ts              # 工具 → AI SDK tools
├── agentMemory.ts              # 跨会话记忆管理
├── aiConfigService.ts          # AI 配置服务（含历史配置清理）
├── featureConfigService.ts     # 功能级模型配置
├── aiTaskQueue.ts              # 批量任务队列与进度重算
├── aiErrors.ts                 # 错误分类
├── constants.ts                # 日志模块名
├── usage.ts                    # 用量记账与配额
├── vectorIndex.ts              # 分块、嵌入、Vectorize 读写、混合检索
├── workersAiModels.ts          # Workers AI 内置兜底清单
├── workersAiCatalog.ts         # Workers AI 实时模型目录（含兜底）
├── features.ts                 # 文件摘要 / 图片标签 / 智能重命名
├── utils.ts                    # 通用工具函数
├── prompts/agentSystem.ts      # Agent 系统提示词
└── retrieval/fts.ts            # FTS5 关键词检索

apps/api/src/lib/ai/agentTools/   # 工具模块
├── index.ts                    # 工具统一入口 + AgentToolExecutor
├── types.ts                    # 工具类型定义
├── agentToolUtils.ts           # 工具通用函数
├── search.ts                   # 搜索工具
├── content.ts                  # 内容理解工具
├── navigation.ts               # 导航工具
├── stats.ts                    # 统计工具
├── fileops.ts                  # 文件操作工具
├── tags.ts                     # 标签管理工具
├── share.ts                    # 分享链接工具
├── version.ts                  # 版本管理工具
├── notes.ts                    # 笔记备注工具
├── permission.ts               # 权限管理工具
├── storage.ts                  # 存储管理工具
├── system.ts                   # 系统管理工具
└── ai-enhance.ts               # AI 增强工具

apps/web/src/
├── pages/
│   ├── AIChat.tsx              # AI 对话页面
│   └── AISettings.tsx          # AI 配置中心
└── components/ai/
    ├── AIChatWidget.tsx        # 全局悬浮聊天组件
    ├── AISummaryCard.tsx       # 文件摘要卡片
    ├── ImageTagsDisplay.tsx    # 图片标签展示
    ├── SmartRenameDialog.tsx   # 智能重命名弹窗
    ├── chat/                   # ChatHeader / ChatSidebar / Composer / MessageBubble /
    │                           # ToolCallCard / PlanProgressBar / StatusStrip 等
    └── settings/               # AdvancedConfigPanel / IndexProcessingTab / VectorsTable /
                                # UsageTab / ProvidersSection / ModelFormModal / ProviderManageModal
```

### 核心类/函数

#### modelService / modelRuntime（模型配置与运行时）

读取配置与调用分离；仅主 Agent 流式会话走 AI SDK（`modelRuntime.ts`），后台功能、通用文本与 PDF 原生摘要、向量、模型测试探测走 Socle 内核与组件（`socleRuntime.ts` / `socleEmbed.ts` / `socleProbe.ts`），各路径复用同一份模型配置解析与密钥解密：

```typescript
// modelService.ts — 只读 D1 配置
getActiveModel(env, userId): Promise<ModelConfig | null>;
getModelById(env, userId, modelId): Promise<ModelConfig | null>;
getAllModels(env, userId): Promise<ModelConfig[]>;

// modelRuntime.ts — AI SDK 解析 / 调用（仅主 Agent 流式）
resolveModelRuntime(env, userId, modelId?): Promise<{ model, config }>;
resolveModelRuntimeWithFallback(env, userId, modelId?): Promise<{ model, config }>;
buildProviderOptions(featureType, config): ProviderOptions | undefined;
resolveEmbeddingProvider(env): Promise<EmbeddingProvider>; // 实现已切 socleEmbed

// socleRuntime.ts / socleProbe.ts / socleEmbed.ts — Socle 内核与组件
completeText(env, userId, request, options?): Promise<CompleteResult>;
runOsshelfChatComponent(options): Promise<OssshelfChatComponentResult>;
transcribeWithSocle(env, userId, audio, options?): Promise<OssshelfTranscribeResult>;
runOssShelfReadonlySubagent(options): Promise<OssshelfSubagentRunResult>;
probeChatWithSocle(env, config, options): Promise<SocleProbeResult>;
createSocleEmbeddingProvider(env, modelKey, options?): Promise<SocleEmbeddingProvider>;
```

#### OSSShelfAgent（Agent 运行时）v3.2.0

```typescript
class OSSShelfAgent extends AIChatAgent {
  onChatMessage(onFinish, options): Promise<Response>;
}
```

- 会话状态（消息、审批）由 Durable Object 持有，支持断线续传与多端同步
- `streamText` + `toUIMessageStreamResponse()` 输出 AI SDK v7 UI 消息流
- 写操作通过 `needsApproval` 暂停，用户批准后在同一轮继续执行
- `onFinish` 写入 `ai_usage_events`（真实 token）与 `ai_chat_messages`（审计镜像）

#### AgentToolExecutor（工具执行器）v2.3.0

```typescript
class AgentToolExecutor {
  execute(toolName: string, args: Record<string, unknown>): Promise<unknown>;
  executeConfirmed(toolName: string, args: Record<string, unknown>): Promise<unknown>;
}

// 工具定义
interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
}
```

#### 三层回退机制

```
1. 功能级模型配置（如摘要专用模型）
       ↓ 失败
2. 用户默认活跃模型
       ↓ 失败
3. Workers AI 默认模型（Llama 3.1 8B）
```

### 数据库表

#### ai_models（模型配置表）

| 字段              | 类型    | 说明                                      |
| ----------------- | ------- | ----------------------------------------- |
| id                | text    | 主键 UUID                                 |
| user_id           | text    | 用户 ID                                   |
| name              | text    | 模型显示名称                              |
| provider          | text    | providers: workers_ai / openai_compatible |
| model_id          | text    | 模型 ID                                   |
| api_endpoint      | text?   | API 端点（OpenAI 兼容）                   |
| api_key_encrypted | text?   | 加密的 API Key                            |
| is_active         | integer | 是否激活 (0/1)                            |
| capabilities      | text    | 能力 JSON 数组                            |
| max_tokens        | integer | 最大 Token 数                             |
| temperature       | real    | 温度参数                                  |
| system_prompt     | text?   | 系统提示词                                |
| config_json       | text    | 扩展配置 JSON                             |
| created_at        | text    | 创建时间                                  |
| updated_at        | text    | 更新时间                                  |

#### ai_chat_sessions（对话会话表）

| 字段                | 类型    | 说明                            |
| ------------------- | ------- | ------------------------------- |
| id                  | text    | 主键 UUID                       |
| user_id             | text    | 用户 ID                         |
| title               | text    | 会话标题                        |
| model_id            | text?   | 最近使用的模型（`ai_models.id`） |
| last_tool_call_count | integer | 最近一轮工具调用数              |
| total_tokens_used   | integer | 会话累计 token（含预扣估算）    |
| created_at          | text    | 创建时间                        |
| updated_at          | text    | 更新时间                        |

#### ai_chat_messages（对话消息表）

DO 是消息事实源，这张表是审计镜像：历史统计、导出、DO 重建都读它。

| 字段           | 类型     | 说明                                   |
| -------------- | -------- | -------------------------------------- |
| id             | text     | 主键 UUID                              |
| session_id     | text     | 会话 ID                                |
| role           | text     | 角色: user / assistant / system        |
| content        | text     | 消息内容                               |
| sources        | text?    | 来源文件 JSON                          |
| model_used     | text?    | 本次回复使用的模型（配置名）           |
| latency_ms     | integer? | 响应延迟（毫秒）                       |
| tool_calls     | text?    | 工具调用 JSON 数组                     |
| reasoning      | text?    | 推理内容                               |
| input_tokens   | integer  | 输入 token（默认 0）                   |
| output_tokens  | integer  | 输出 token（默认 0）                   |
| aborted        | integer  | 是否中断（0/1）                        |
| mentioned_files | text?   | 用户引用文件 JSON：`[{id,name}]`；旧数据可能是 `["id"]` |
| created_at     | text     | 创建时间                               |

#### ai_model_probe_runs / ai_model_probe_results（模型批量探测，迁移 131）

`ai_model_probe_runs` 记录一次批量探测的主人、模型范围、状态与时间；`ai_model_probe_results` 每模型每轮一条，记录成功/失败、TTFT、总延迟、错误。只做可用性与延迟，不做质量评分；结果由 `probeService.aggregateProbeResults` 聚合为成功率与 p50/p95。

#### files 新增字段（迁移 132）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| document_text | text? | DOCX/PPTX/XLSX/PDF 抽取的正文（含按原位置插入的图片描述），索引与摘要复用 |
| extract_version | text? | 抽取器版本（Office 为 `doc-extract-v2`，PDF 为 `doc-extract-v3-pdf`）；不一致时索引、摘要与对话读取会自动重跑 |

#### 消息 metadata 契约（前端 → DO → D1）

`UIMessage.metadata` 同时用于乐观渲染与持久化恢复，字段定义见 `OSSShelfAgent.MessageMetadata`：

| 字段          | 产生方            | 用途                                       |
| ------------- | ----------------- | ------------------------------------------ |
| createdAt     | DO 持久化前补全   | 时间显示；缺失时前端用有界 fallback 时间   |
| modelId/modelName/provider | 流 `start` 事件 | 每条回复右下角模型标签                     |
| usage         | 流 `finish` 事件  | 输入/输出/总/缓存 token，消息级用量         |
| latencyMs     | 流 `finish` 事件  | 耗时展示                                   |
| toolCallCount | 客户端发送/DO     | 会话统计                                   |
| mentionedFiles | 客户端发送       | 用户引用文件，刷新后仍显示（上限 20 个）   |

前端发送时通过 `sendMessage({text},{body, metadata})` 带上 `mentionedFiles`，DO 随消息持久化并镜像到 `ai_chat_messages.mentioned_files`；`seedFromAudit` 重建历史时按 id 回查 `files` 表补全文件名。


#### ai_confirm_requests（确认请求表）— 已移除

v3.2.0 起工具审批由 AI SDK `needsApproval` 在 Durable Object 内管理，迁移 `111_remove_legacy_chat.sql` 已删除该表。

---

## 可执行 AI 建议（2026-12-01）

建议不是“提示文案”，而是 `{ category, severity, title, description, targets[], actions[] }` 的结构化对象；每个 action 直接携带 Agent 工具名与参数，由 `/api/ai/suggestions/apply` 走既有 `AgentToolExecutor` 执行，写/破坏性动作必须显式 `confirm`。

- 后端聚合：`apps/api/src/lib/ai/suggestionService.ts`，覆盖元数据缺失、索引缺失、重复/大文件、过期分享、即将到期授权、回收站临期、未读通知。
- 执行白名单：`APPLY_ALLOWED_TOOLS`；不可恢复动作：`DESTRUCTIVE_APPLY_TOOLS`。
- 前端面板：`apps/web/src/components/ai/suggestions/AiSuggestionPanel.tsx`，挂在仪表盘，移动端单列、桌面双列。

## AI 文件整理（策略 D，2026-12-01）

- 流程：`preview`（只落计划，不移动）→ 用户勾选 → `apply`（真实移动）→ `revert`（按 moves 反向移动）。
- 策略：`mixed`（AI 标签主题优先，否则按类型）、`by_type`、`by_time`；不重命名文件；只处理指定文件夹直接子文件；单批 ≤200。
- 表：`ai_organize_batches`、`ai_organize_moves`（迁移 `129_ai_organize_batches.sql`）。
- 入口：文件页工具栏「AI 整理」、移动端 FAB 菜单「AI 整理」。

## AI 工具覆盖（2026-12-01）

新增 `apps/api/src/lib/ai/agentTools/collab.ts` 8 个工具（团队 / 评论 / 通知 / 回收站）与 `purge_expired_shares`，工具总数 113。盘点与智能化评估见 [AI 工具盘点](./plans/2026-12-01-ai-tools-audit-and-upgrade.md)。

## 相关文档

- [API 文档 - AI 部分](./API_AI.md)
- [更新日志](../CHANGELOG.md)
- [架构文档](./architecture.md)
