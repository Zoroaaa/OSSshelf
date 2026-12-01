# OSSshelf 全局功能审计与升级方案（2026-12-01）

- 代码基线：`bd82403`（v3.2.0），工作区无未提交改动
- 审计方式：只读静态走读 + 定向 grep + 配置/迁移/CI 核对；**未做运行时压测与真实桶/模型验证**
- 规模：`apps/api/src` 约 5.2 万行、`apps/web/src` 约 4.7 万行；测试文件 api 36 / web 6 / shared 1
- 与既有审计的关系：11-23 方案中的 P0 安全项、SW 缓存错配、上传并发、预览器懒加载、CI 门禁等**已在当前代码确认修复**，本方案不重复；下面只列当前仍存在或新发现的问题。

---

## 0. 结论摘要

当前系统"主干功能完整、工程质量中上"，剩余问题集中在四处：

1. **反馈通道断点**：`/ai-chat`、`/accept-invite`、`/verify-email` 三个独立路由没有挂 `Toaster`，页面内的 `toast()` 全部静默丢失（真实 bug，非体验问题）。
2. **失败伪装成空数据**：全站 85 处 `useQuery`，仅 15 处处理 `isError`；文件主列表失败时直接展示"空目录"。
3. **规模化隐患**：文件列表把"全部授权/收藏/标签文件 ID"塞进 `inArray`；管理端用户列表按用户循环查 D1（N+1）。
4. **测试只覆盖"工具函数与 AI 内核"**：32 个路由文件里 30 个没有路由级测试，前端仅 6 个测试文件，无覆盖率、无 E2E。

按第 8 节路线推进：Phase 0 先把 1.1/1.2/6.2 三个用户可感知问题修掉并补回归测试，再做数据面与 UI 批次化治理。

---

## 1. 功能优化（修复现有缺陷）

| 编号 | 优先级 | 问题与证据 | 影响 | 可执行动作 |
|---|---|---|---|---|
| F-1 | **P0** | 三个独立路由未挂 Toaster。`App.tsx:151-158`（verify-email）、`App.tsx:178-186`（invite）、`App.tsx:390-406`（ai-chat）都只在 `PrivateRoute + Outlet` 下渲染；`Toaster` 只出现在 `MainLayout.tsx:359` 与 `AuthLayout.tsx:24`。但这三页都在用 toast：`VerifyEmail.tsx:19`、`AcceptInvite.tsx:43`、`AIChat.tsx:66`、`Composer.tsx:62` | 邮件验证结果、接受邀请结果、AI 会话删除/重命名/清空、粘贴上传失败等提示**全部不可见** | 在 `App.tsx` 根部（`GlobalConfirmDialog` 旁）挂一个全局 `<Toaster />`，删掉两个 layout 内的重复挂载。Radix Toast 走 Portal，不依赖布局 |
| F-2 | **P0** | 文件主列表只解构 `isLoading/refetch`，没有 `isError`：`Files.tsx:245-276`；失败后 `files = filesData?.items ?? []`（`Files.tsx:278`） | 请求失败时显示成"空目录"，用户会误以为文件丢失 | 增加 `isError` + `error`，渲染 `ErrorState`（`AsyncState.tsx:86`）并在 `onRetry` 调 `refetch()`；空态需以"请求成功且 total=0"为前提 |
| F-3 | P1 | 授权/收藏/标签筛选把完整 ID 列表放进 `inArray`：`files.ts:708-717`（收藏）、`730-743`（标签）、`767-811`（授权文件与用户组授权） | 授权文件或收藏数量大时，SQL 绑定参数逼近 D1/SQLite 上限，且每次列表查询都要先全量取 ID | 改为 `EXISTS` 相关子查询或 `JOIN file_permissions/user_stars/file_tags`；保留分页与排序，不在应用层拼 ID 数组 |
| F-4 | P1 | 管理端用户列表 N+1：`admin.ts:73-109` 对每个用户执行一次 files 全量查询 + 一次 buckets 查询 | 用户数 1000 时单请求 2001 次 D1 查询，管理页超时/超限 | 改为一条 `LEFT JOIN (SELECT user_id, SUM(size)... GROUP BY user_id)` 与一条 buckets 聚合查询；配合分页 |
| F-5 | P1 | AI 限流响应不符合统一错误契约：`aiRateLimit.ts:33-48` 手写 `success:false`，`code` 是字面量 `'AI_RATE_LIMIT'`，缺 `name/requestId/timestamp` | 前端无法按错误码统一处理，排障缺少 requestId；`AI_RATE_LIMIT` 未登记进 `ERROR_CODES` | 在 `packages/shared` 登记 `AI_RATE_LIMIT`/`AI_QUOTA_EXCEEDED`，改用 `throwAppError(code)`，配额明细放 `details` |
| F-6 | P2 | `authMiddleware` 仍有约 16 处手写错误响应：`middleware/auth.ts:41,51,60,68,81,90,113,122,130,146,186,207,225,234`，缺 `requestId/timestamp` | 与 `AGENTS.md §3.4` 契约不一致；401 排障无法关联日志 | 子应用已统一安装 `installErrorHandler`，直接改为 `throwAppError('UNAUTHORIZED'|'TOKEN_INVALID'|...)`；或抽一个内部 `unauthorizedResponse()` 统一补字段 |
| F-7 | P2 | 分页参数校验不一致：`notifications.ts:24-25` 的 `limit` 未设上限（可传 100000）；`Files.tsx:281` 把后端返回值强转为 `20|50|100` | 可被用来放大查询；页大小异常时分页器计算错误 | 复用 `lib/pagination.ts` 统一 clamp（1..100）；前端按实际 `limit` 计算总页数，不做类型强转 |
| F-8 | P2 | 文档元数据缺 `Tags` 模块：`routes/docs.ts:37-70` 覆盖 25 个标签，无 `Tags`；`docs/api.md` 只有概览 | `/api/docs` 看不到标签接口 | 补 `tags` 路由的 `routeMetadata`，并在 `docs/api.md` 补分组清单 |
| F-9 | P2 | 治理文档漂移：`AGENTS.md §3.5/§7` 写"最大 123、下一个 124"，实际迁移已到 `125_file_tags_definition_nullable.sql`（下一个 126）；`docs/architecture.md` 更新日期仍是 2026-11-04 | 新人和 Agent 会按错误编号建迁移 | 改 AGENTS.md 为"当前最大 125，下一个 126"；architecture 增补团队/笔记/Webhooks/通知/AI 任务表 |

---

## 2. 功能增强（在现有能力上加深）

| 编号 | 优先级 | 现状与证据 | 增强动作 |
|---|---|---|---|
| E-1 | P1 | 批量接口只有删除/移动/重命名/永久删除/恢复/打包：`routes/batch.ts:60,100,159,199,291,326` | 增加 `POST /batch/tag`（批量打/取消标签）与 `POST /batch/permission`（批量授权/撤销），复用 `tagService` 与 `permissionService` |
| E-2 | P1 | 回收站只提示"不占配额"，不显示到期时间（`Trash.tsx:123`），保留期由 `TRASH_RETENTION_DAYS=30` 控制（`wrangler.toml:98`） | 列表返回 `purgeAt = deletedAt + retentionDays`，页面显示"剩余 N 天"；cron 清理前 3 天写一条 `notifications`（**已完成**） |
| E-3 | P1 | 通知只在权限申请、笔记提及、分享上传等场景写入（`permissionService.ts:499/614/646`、`notes.ts:132/170`、`share.ts:886/1552`）；无配额预警 | 上传/转存成功后检查 `users.storage_used / storage_quota`，80%/95% 各写一次通知（同周期去重）；前端通知中心已就绪（`components/notifications/`）（**已完成**） |
| E-4 | P1 | 文件页搜索**早已**走 `/api/search`（`Files.tsx` → `hooks/useFileSearch.ts` → `searchApi.query`）；本批未改动。`routes/files.ts` 的 `LIKE files.name` 仍被文件夹选择器搜索与目录复用调用（`FolderPickerDialog.tsx`、`useFolderUpload.ts`），不能直接删 | **原已存在，不再作为本轮新增**；LIKE 仅保留给上述两个调用方，若后续迁移需先给它们换成目录级接口 |
| E-5 | P2 | WebDAV `LOCK/UNLOCK` 是无状态实现（`routes/webdav.ts:153-156,1120`） | 二选一：① 增加 `dav_locks` 表 + token 校验，写冲突返回 423；② 明确"不支持多客户端并发锁"并写入 `docs/deployment.md`，避免 Office/WinSCP 误判（**已完成：方案②**） |
| E-6 | P2 | 去重/秒传能力在服务端（`lib/dedup.ts`），但上传完成反馈只有"上传成功"（`useFolderUpload.ts`） | 让上传接口返回 `deduped: true`，前端展示"秒传（已存在相同内容）"，并跳过进度动画 |
| E-7 | P2 | AI 任务有 `ai_task_runs/ai_task_steps` 与任务页（`pages/Tasks.tsx`）；**任务页逐条重试/取消原本就有**（`Tasks.tsx` retry/abort + `routes/tasks.ts` `/:taskId/retry`） | 本轮仅新增"批量重试失败项"（`/api/ai/tasks/retry-failed` + AI 设置 `TaskProgress` 入口）；任务页能力不重复实现 |
| E-8 | P2 | 分享有下载次数限制与审计，但没有分享维度统计 | 基于 `audit_logs`（已建 `idx_audit_logs_resource`）在 `/api/analytics` 增加"分享访问趋势/来源 Top"，分享详情页展示 |

---

## 3. 新功能建议（基于当前缺口，非拍脑袋）

| 编号 | 优先级 | 缺口证据 | 建议 |
|---|---|---|---|
| N-1 | P1 | 全仓无 TOTP/2FA 代码（grep `2FA|totp|MFA` 仅命中 pdf worker） | 增加 TOTP 双因素：`users` 增 `totp_secret/totp_enabled`，登录二次校验，生成 10 个恢复码；管理员可强制开启（**用户自助已完成；管理员强制开启未实现**） |
| N-2 | P1 | 无评论表（migrations 无 `CREATE TABLE *comment*`）；现有 `file_notes` 是整篇笔记，不能定位到文件片段 | 文件/分享页评论与批注：新表 `file_comments(file_id, user_id, parent_id, body, anchor, resolved_at)`；复用 `note_mentions` 的通知机制（**已完成：文件详情 + 单文件分享页登录用户；匿名访客不可评论；文件夹内逐文件评论未做**） |
| N-3 | P2 | `FileDetailPanel` **原本已有"访问记录"**（`access_logs` + 统计 + 分页）；缺的是 `audit_logs` 维度的上传/重命名/移动/分享/权限变更时间线 | 本轮只补了动作中文标签、IP/错误字段；**audit 活动时间线未实现，不按新能力计** |
| N-4 | P2 | PWA 已缓存 SPA（`public/sw.js`），但没有离线写队列 | 离线上传队列：IndexedDB 存文件 + 网络恢复后自动续传（复用 `presignUpload` 分片逻辑）（**已完成：文件页标题旁有"离线队列"入口，可查看/单条重试/删除/全部重试**） |
| N-5 | P2 | AI 只有摘要/图片描述/标签/语义搜索/重命名（`docs/AI_FEATURES.md`） | 增加 OCR（图片文字提取入 FTS）与音视频转写（Whisper 类模型），产物写入 `file_chunks` 复用检索链路（**已完成**） |
| N-6 | P2 | 存储桶只有创建/编辑/对账，无主动连通性巡检 | 管理端"存储桶健康检查"：定时 HEAD bucket + 写探针对象，失败写通知；与 `storageReconciliation` 告警共用通道（**已实现用户存储桶页的批量巡检；管理端与定时巡检未做**） |
| N-7 | P3 | 全站中文硬编码，`AGENTS.md §5` 明确"无 i18n" | 若要对外，先抽 `t()` 与文案字典（仅框架，不翻译），避免后续大改 |
| N-8 | P3 | 团队有资源挂载（`team_resources`），但没有团队级配额 | 团队空间配额：`teams.storage_quota/used`，上传前校验，超限返回专用错误码 |

---

## 4. 前端 UI 优化

| 编号 | 优先级 | 问题与证据 | 动作 |
|---|---|---|---|
| U-1 | **P1** | 手写弹窗约 40 处（`fixed inset-0` 共 56 处匹配，扣除 `AppDialog.tsx:76`、`MobileDialog.tsx:107/163`、布局遮罩）。典型：`ShareDialog.tsx:46,153`、`FolderPickerDialog.tsx:145`、`MigrateBucketDialog.tsx:159`、`WebhookCreateDialog.tsx:103,145`、`GroupMemberDialog.tsx:132,141`、`TeamResourceMountDialog.tsx:164,173`、`AISettings.tsx:1351,1398`、`AIChat.tsx:933`、`Files.tsx:1894/1914/1938`、`Buckets.tsx:772`、`Downloads.tsx:163`、`NewFileDialog.tsx:528`、`FilePermissionsDialog.tsx:274`、`ModelFormModal.tsx:172`、`ProviderConnectionModal.tsx:239`、`SmartRenameDialog.tsx:71`、`NoteEditor.tsx:69` | 这些弹窗缺少焦点陷阱、Escape、滚动锁与 `aria-modal`（基准实现见 `AppDialog.tsx:73-87`）。按"高频优先"迁移：分享 → 文件夹选择 → 存储桶迁移 → AI 设置确认框；移动端统一 `MobileDialog` |
| U-2 | P1 | `z-50` 字面量 55 处，违反"只用语义 token"（`AGENTS.md §5`）；`z-[...]` 仅 1 处 | 迁移到 `z-overlay`（50）/`z-popover`（60）/`z-toast`（70）；`dialogStack.ts` 已提供语义常量，可加 lint 守卫禁止新增 `z-50` |
| U-3 | P2 | 21 处 `md:` 与 `lg:` 混用 | 统一到 `lg`（1024px），移动端用无前缀 + `lg:`，删除 `md:` |
| U-4 | P1 | `Files.tsx` 1895 行、30+ `useState/useEffect`，无任何 `React.memo/useMemo`；搜索态不分页（`Files.tsx:283-285` 明确"搜索结果不分页"） | 拆分为 `FilesToolbar/FilesTable/FileContextMenu/FileDialogs`；列表行 `memo`；搜索/大目录接虚拟列表（`@tanstack/react-virtual`）；搜索走分页 |
| U-5 | P2 | `AsyncState` 几乎未落地：`LoadingState` 只在本文件出现，`ErrorState` 仅 3 个业务文件使用（`FileEditor`、`MarkdownPreview`、`NotePanel`） | 与 F-2/F-3 一起把列表页/详情页迁移到统一三态；禁止"`isLoading ? spinner : data ?? []`"写法 |
| U-6 | P2 | 移动端 375px 未做回归；手写弹窗多为 `p-4 + max-w-*`，长表单易溢出 | 每批弹窗迁移后用 Chrome 375px/1024px 实点；优先检查 `AISettings`、`ShareDialog`、`NewFileDialog` |
| U-7 | P3 | 硬编码十六进制色仅 20 处（`storage.ts:9`、`Buckets.tsx:3`、`theme.ts:2` 等），风险低 | 存储商品牌色可保留，但集中到常量文件，避免散落 |

---

## 5. 运行流畅度优化

| 编号 | 优先级 | 问题与证据 | 动作 |
|---|---|---|---|
| P-1 | P1 | 同 F-4：管理端 N+1（`admin.ts:73-109`） | 聚合查询 + 分页，见 F-4 |
| P-2 | P1 | 同 F-3：`files.ts` 授权/收藏/标签 `inArray` 无界 | `EXISTS/JOIN` 改写，见 F-3 |
| P-3 | P1 | `Files.tsx` 整页级组件，任一 state 变化都会重渲染整张表与所有菜单 | 拆组件 + `memo` + 事件回调 `useCallback`；分页大小默认 50 时收益最明显 |
| P-4 | P1 | React Query 全局 `retry: 1` 对 4xx 也重试（`main.tsx:10-17`）；大量页面把 `staleTime` 降到 10–30s（`Buckets.tsx:593`、`AISettings.tsx:129-153`） | 全局 `retry: (count, err) => !is4xx(err) && count < 2`；`staleTime` 默认 5min，只有实时性明确的页面单独覆盖并注释原因 |
| P-5 | P2 | 搜索/大目录一次渲染全部结果 | 虚拟列表 + 分页；文件行高度固定，适合 `react-virtual` |
| P-6 | P2 | 生产环境仍全量启用 `logger()` 与 `prettyJSON()`（`index.ts:58-59`） | 按 `ENVIRONMENT` 条件挂载；生产只保留结构化 `logger`（`@osshelf/shared`），减少每请求开销 |
| P-7 | P2 | `wrangler.toml:81-89`：`[observability] enabled=false` 但 `logs.enabled=true/persist=true` | 明确意图：若要排障保留 logs，就把 observability 打开并设采样；否则关闭 persist 控成本。二者不应矛盾 |
| P-8 | P2 | 代理下载超过 50MB 直接拒绝（`downloadFile.ts:44-54`） | 大文件改走"预签名直链"已支持；对不支持直链的桶，用 File System Access API 流式写盘（Chrome）或引导 WebDAV，避免内存翻倍 |
| P-9 | P3 | `vite.config.ts:36-43` 只拆 `services`，其余依赖随路由自动分块 | 保持现状即可；若要进一步降首屏，可把 `react-markdown/rehype-highlight/katex` 与 `highlight.js` 样式移出首屏（`SafeMarkdown` 已可按需懒加载） |
| P-10 | P3 | `useToast` 的 `useEffect` 依赖 `[state]`（`useToast.ts:166-177`），每次 toast 变化都重订阅 | 改为空依赖 `[]`（`setState` 稳定），减少高频提示时的监听器抖动 |

---

## 6. 错误提醒优化

| 编号 | 优先级 | 问题与证据 | 动作 |
|---|---|---|---|
| R-1 | **P0** | 同 F-1：三个独立路由无 Toaster | 全局挂载，见 F-1 |
| R-2 | P1 | `getErrorMessage` 只特判 413（`utils/index.ts:57-64`），401/403/404/409/429/5xx、超时（`ECONNABORTED`）、断网（`ERR_NETWORK`）都落到后端英文/axios 英文 | 建立"状态码 + 错误码 → 中文动作建议"映射：401 重新登录、403 申请权限、409 改名、429 稍后重试、超时"网络较慢"、断网"检查网络"；保留后端 `error.message` 优先 |
| R-3 | P1 | 无全局查询错误回调：`main.tsx` 只配置 `staleTime/retry`；后台 refetch 失败完全静默 | 给 `QueryCache` 加 `onError`（按 `queryKey` 去重 + 限频），仅提示一次"数据刷新失败，显示的是缓存内容" |
| R-4 | P1 | Toast 统一 5 秒后移除（`useToast.ts:6-7`） | `destructive` 提示改为"手动关闭或提供操作按钮"，普通成功提示保持 5 秒；错误提示带"复制 requestId"动作 |
| R-5 | P2 | 401 拦截直接 `window.location.href='/login'`（`api-client.ts:36-41`），丢失当前路由与查询参数 | 跳转前拼 `?redirect=`，登录后回原页；同时清空 Query 缓存 |
| R-6 | P2 | 无全局离线提示（仅 `PWAInstallPrompt.tsx:127-147` 局部判断） | 在 `App.tsx` 挂一个全局在线状态条：离线常驻、恢复后自动刷新当前查询 |
| R-7 | P2 | 错误响应缺 `requestId` 的路径仍存在（F-5/F-6） | 统一后，前端错误提示提供"复制错误编号"按钮，客服可按 requestId 查日志 |
| R-8 | P3 | AI 错误已有 `ErrorBanner` + 重试（`components/ai/chat/ErrorBanner.tsx`），但 provider 原始报错可能直接展示 | 在 `lib/ai/aiErrors.ts` 统一脱敏为"模型服务异常/密钥无效/额度不足"三类，原始信息只进日志 |

---

## 7. 测试体系建立

### 7.1 现状

| 维度 | 现状 |
|---|---|
| 测试规模 | api 36 个文件（集中在 `lib/ai`、工具函数、少数集成），web 6 个，shared 1 个 |
| 路由覆盖 | 32 个路由文件中 30 个无路由级测试；仅有 `docs.test.ts`、`docs.metadata.test.ts`、`errorContract.test.ts`、`share.deletedFilter.test.ts`、`tags.integration.test.ts` |
| 前端覆盖 | 仅 `dialogStack`、`excelTable`、`FileTagsManager`、`useAIChatUi`、`agentMessages`、`clearClientCaches` |
| 覆盖率/E2E | 三个 vitest 配置均无 coverage；无 Playwright/Cypress；`scripts/smoke-test.mjs` 仅本地手动 |
| CI | `.github/workflows/deploy-api.yml` 已含 typecheck、lint 基线门禁、`pnpm test`、依赖审计——基础门禁已具备 |

### 7.2 建设动作

| 编号 | 优先级 | 动作 | 验收 |
|---|---|---|---|
| T-1 | P1 | 接入 `@vitest/coverage-v8`：api/web/shared 各加 `coverage` 配置，先出报告不设阈值；两轮后设增量阈值（api 行覆盖 ≥60%，web ≥30%，新文件 ≥80%）（**已完成配置，阈值未设**） | CI 产物含 coverage，PR 可见增减 |
| T-2 | P1 | 路由层测试优先四组：`auth`（登录/注册/401/403）、`files`（列表权限过滤、分页、软删）、`permissions`（授权/撤销/申请审批）、`admin`（用户聚合新实现）。用 `test/d1Shim.ts` 建内存库（**已完成：8 个路由集成测试**） | 每个路由至少 1 happy + 1 边界 + 1 权限拒绝 |
| T-3 | P1 | 为 F-1/F-2/F-3/F-4 补回归测试：Toaster 在独立路由可见、Files 列表失败显示错误态、`inArray` 改写后大授权集结果正确、admin 聚合结果与旧实现一致 | 测试先红后绿，防止回退 |
| T-4 | P1 | 前端补：`api-client` 401 拦截（含 redirect）、`getErrorMessage` 各状态码、`useFileMutations` 成功/失败 toast、`Files` 错误态 | web 测试文件从 6 增至 12+ |
| T-5 | P2 | 扩展契约守卫：`errorContract.test.ts` 覆盖 `auth` 中间件与 `aiRateLimit`；新增静态扫描脚本禁止 `routes/**` 新增手写 `success:false`、禁止 `components/**` 新增 `fixed inset-0`（`components/ui` 白名单） | CI 新增两处扫描，存量按基线冻结 |
| T-6 | P2 | E2E 最小集（Playwright，手动/每日触发）：登录、上传、下载、创建分享并匿名访问、无权限 403（**部分完成：登录/403/弹窗/离线队列已跑通；上传/下载/分享依赖真实桶，保留 fixme**） | 5 条链路稳定通过 |
| T-7 | P3 | `smoke-test.mjs` 扩展为 CI 可用的集成冒烟：健康检查、登录、文件列表、AI 配额拒绝 | 本地与 CI 共用同一脚本 |

---

## 8. 实施路线

| 阶段 | 内容 | 交付验证 |
|---|---|---|
| **Phase 0（立即）** | F-1 全局 Toaster、F-2 文件列表错误态、R-2 错误文案映射；同步补 T-3/T-4 对应回归 | `pnpm --filter web test` + 375/1024 实点三页（AI 对话/接受邀请/验证邮箱） |
| **Phase 1（数据面）** | F-3 `inArray` 改写、F-4 admin 聚合、F-5 错误码登记、R-3 全局查询错误 | `pnpm --filter api test`；F-4 前后结果对拍 |
| **Phase 2（UI 批次）** | U-1 弹窗迁移（按高频分组）、U-2 z-index、U-4 Files 拆分、U-5 AsyncState | `pnpm build:web` + 移动端实点；每批一个 PR |
| **Phase 3（测试与增强）** | T-1/T-2/T-5/T-6、E-2/E-3/E-4、N-1/N-2 | 覆盖率报告、E2E 通过、功能验收 |
| **Phase 4（可选）** | E-5/E-7、N-3/N-4/N-5/N-6 | 按产品优先级排期 |

每阶段遵循仓库规范：迁移只增编号（已到 **128**，下一个 **129**）、shared 改完先 build、公开接口补 `routeMetadata`、部署/远程迁移不由 Agent 执行。

---

## 9. 未验证项

- 未执行真实 D1 执行计划（`EXPLAIN QUERY PLAN`），F-3/F-4 的收益基于查询结构推断；实施时需在本地 D1 对拍。
- 未用真实存储桶/模型密钥验证下载、预览、AI 链路。
- 未做 Chrome Lighthouse / 包体积实测；P-9 的收益需 `pnpm build:web` 后看产物。
- 移动端问题基于静态样式判断，U-6 需 375px 实机/模拟器确认。

---

## 10. 实施状态核对（2026-12-01）

| 项 | 实际状态 | 说明 |
|---|---|---|
| E-4 搜索 | **原已存在** | 文件页早已使用 `useFileSearch` → `/api/search`；本批未改。`routes/files.ts` 的 LIKE 仍被 `FolderPickerDialog` 与 `useFolderUpload` 依赖，保留 |
| E-7 任务重试 | **部分为原有能力** | `Tasks.tsx` 逐条重试/取消与 `/api/tasks/:taskId/retry` 早在基线中存在；本轮只新增"批量重试失败项" |
| N-3 时间线 | **仅标签补全** | 文件详情"访问记录"（access logs）原本就有；`audit_logs` 活动时间线未做 |
| N-1 2FA | **部分完成** | 用户自助开启/登录二次校验已完成；管理员强制开启未实现 |
| N-2 评论 | **完成（有边界）** | 文件详情 + 单文件分享页；分享页仅登录用户可见，匿名访客不可评论；文件夹内逐文件评论未做 |
| N-4 离线队列 | **完成** | 文件页标题旁可见入口，支持查看/单条重试/删除/全部重试 |
| N-5 OCR/转写 | 完成 | 文件详情按 MIME 条件展示 |
| N-6 桶巡检 | **部分完成** | 用户存储桶页支持批量巡检；管理端与定时巡检未做 |
| E-2/E-3/E-5 | 完成 | 回收站到期时间与提醒、80%/95% 配额通知、WebDAV 锁语义文档 |
| T-1/T-2/T-5/T-6 | 部分完成 | coverage 配置、8 个路由集成测试、E2E 骨架已落地；覆盖率阈值与真实桶 E2E 未完成 |

