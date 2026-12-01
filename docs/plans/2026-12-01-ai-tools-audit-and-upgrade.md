# AI 工具盘点、智能化评估与补齐

- 日期：2026-12-01
- 范围：`apps/api/src/lib/ai/agentTools/`、`apps/api/src/lib/ai/suggestionService.ts`、`apps/api/src/lib/ai/organizeService.ts`
- 结论：原 104 个工具覆盖面广，但存在 1 个“空实现”、若干“只给文案不执行”和 4 个业务域缺口；本次已修复关键缺陷并新增 8 个协作域工具，同时把建议链路改造成“结构化 + 可执行”。

## 一、工具清单（改动后）

| 模块 | 数量 | 代表工具 | 智能化评估 |
| --- | --- | --- | --- |
| 搜索 `search.ts` | 8 | search_files / search_duplicates / get_similar_files | 查库真实；`get_similar_files` 原先只用文件名做查询，已改为“摘要+标签+文件名”语义查询 |
| 内容 `content.ts` | 8 | read_file_text / analyze_image / compare_files | 读文件与视觉模型是真实的；`compare_files` 原先只比元数据，已新增行级相似度与差异样例 |
| 导航 `navigation.ts` | 7 | list_folder / get_folder_tree | 真实查库；路径与权限校验完整 |
| 统计 `stats.ts` | 5 | get_storage_stats / get_file_type_distribution | 真实聚合，可用 |
| 文件操作 `fileops.ts` | 17 | move_file / rename_file / batch_delete | 真实执行，写操作走确认机制 |
| 标签 `tags.ts` | 7 | auto_tag_files / list_tags | 真实读写；AI 打标依赖模型配置 |
| 分享 `share.ts` | 9 | create_share / revoke_share / purge_expired_shares / list_shares | 真实执行；撤销为软失效（expiresAt=now），新增 `purge_expired_shares` 硬清理过期记录，避免建议反复出现 |
| 版本 `version.ts` | 4 | list_versions / restore_version | 真实查库；恢复走业务服务 |
| 笔记 `notes.ts` | 5 | get_file_note / update_file_note | 真实读写 |
| 权限 `permission.ts` | 7 | grant_permission / revoke_permission | 真实读写 |
| 存储 `storage.ts` | 8 | get_storage_usage / get_cleanup_suggestions | 清理建议原先只有文案，已改为带 `action.toolName` 的可执行建议；过期分享时间比较修正为 ISO 参数 |
| 系统 `system.ts` | 14 | get_help / get_system_info / get_version_info | 说明类工具以静态文案为主；`get_version_info` 的发布日期与更新日志仍是硬编码，属于“信息类工具”，不参与文件操作 |
| AI 增强 `ai-enhance.ts` | 6 | trigger_ai_summary / trigger_ai_tags / smart_organize_suggest | **`smart_organize_suggest` 原实现把 name/mimeType/parentId 全写成空串，四维度恒为空**，已改为真实查库并复用整理计划 |
| 协作与通知 `collab.ts` | **新增 8** | list_teams / get_team_details / list_file_comments / add_file_comment / resolve_file_comment / list_notifications / mark_notifications_read / list_trash | 真实查库，评论与通知状态为真实写操作 |

合计：**113 个工具**（原 104 + 新增 8 + 过期分享清理 1）。

## 二、确认的问题与修复

| 问题 | 位置 | 修复 |
| --- | --- | --- |
| `smart_organize_suggest` 字段全空，分析结果恒为空 | `agentTools/ai-enhance.ts` | 改为真实查询文件字段，四个维度返回真实数据；归类建议复用 `buildOrganizePlan` |
| `get_cleanup_suggestions` 只返回提示文案 | `agentTools/storage.ts` | 每条建议带 `action: { toolName, args }`，可被 Agent 直接执行 |
| 过期分享用 `datetime('now')` 与 ISO 字符串比较，跨格式误判 | `agentTools/storage.ts` | 改为传入 ISO `now` 参数比较 |
| `compare_files` 只比大小/哈希/摘要有无 | `agentTools/content.ts` | 新增行级相似度、新增/缺失行数与样例 |
| `get_similar_files` 只用文件名做语义查询 | `agentTools/search.ts` | 改为“AI 摘要 + 标签 + 文件名”组合查询 |
| 团队、评论、通知、回收站无 AI 工具 | —— | 新增 `collab.ts` 8 个工具并注册分类 `👥 协作与通知` |

## 三、覆盖缺口与本次补齐

| 业务域 | 原状态 | 本次 |
| --- | --- | --- |
| 团队 | 无工具 | `list_teams`、`get_team_details`（成员 + 挂载资源） |
| 文件评论 | 无工具 | `list_file_comments`、`add_file_comment`、`resolve_file_comment` |
| 通知 | 无工具 | `list_notifications`、`mark_notifications_read` |
| 回收站 | 只能恢复单文件，无法查看 | `list_trash`（含永久删除倒计时） |

仍可继续补的域（本次未做，避免扩大改动面）：Webhook、邀请记录、Telegram 绑定、下载任务/上传分片任务、审计日志查询。它们更偏系统管理，不影响“文件使用”主链路。

## 四、智能化程度判断标准

本次按四项标准评估，而不是“工具有没有”：

1. **数据真实**：是否查库/读文件，而不是回显参数或返回占位结构。
2. **模型真实**：需要理解内容的工具是否真的调用模型（摘要、图片标签、RAG）。
3. **动作可执行**：建议是否带工具名与参数，能否被系统真正执行。
4. **失败可解释**：是否返回错误原因与下一步动作，而不是只有 success/failure。

按此标准，搜索/内容/文件操作/分享/权限/版本/笔记类工具达标；系统说明类（帮助、FAQ、版本）仍是静态信息，属于合理定位；建议类工具已从“文案”升级为“可执行动作”。
