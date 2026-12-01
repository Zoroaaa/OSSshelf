# 文档索引

面向维护者与 AI Agent 的文档地图。**结论以代码与数据库迁移为准**，文档滞后时以 `apps/api/migrations/`、`apps/api/src/index.ts`、`package.json` 为事实源。

## 当前事实文档

| 文档 | 内容 | 维护时机 |
| --- | --- | --- |
| [architecture.md](architecture.md) | 技术栈、项目结构、模块、数据模型、API 设计、安全 | 表/模块/路由变化时 |
| [api.md](api.md) | API 分组导航与统一响应格式 | 新增顶层路由前缀时 |
| [API_AI.md](API_AI.md) | AI 接口明细（对话、配置、索引、OCR/转写、任务重试） | AI 路由变化时 |
| [AI_FEATURES.md](AI_FEATURES.md) | AI 能力、模型、配额、检索与已知边界 | AI 能力/配额变化时 |
| [api-key-guide.md](api-key-guide.md) | API Key 创建、权限范围与调用示例 | API Key 机制变化时 |
| [deployment.md](deployment.md) | 部署架构、Secrets、迁移流程、故障排查 | 部署/绑定/环境变量变化时 |
| [../AGENTS.md](../AGENTS.md) | 协作规范、硬约束、验证命令 | 流程或约束变化时 |
| [../README.md](../README.md) | 项目介绍、快速开始、能力清单 | 对外能力/命令变化时 |
| [../CHANGELOG.md](../CHANGELOG.md) | 版本记录（含 Unreleased） | 每次功能合并 |

## 运维手册（runbooks）

| 文档 | 用途 | 状态 |
| --- | --- | --- |
| [d1-112-repair.md](runbooks/d1-112-repair.md) | 生产 D1「手工执行但未记录」修复 | 保留，AGENTS 与 CI 引用 |
| [encrypt-plaintext-secrets.md](runbooks/encrypt-plaintext-secrets.md) | 明文密钥加密迁移 | 保留，CI 工作流引用 |
| [file-name-dedup.md](runbooks/file-name-dedup.md) | 119 命名唯一索引冲突排查 | 保留 |
| [lint-baseline.md](runbooks/lint-baseline.md) | lint 门禁口径与基线维护 | 保留 |

## 历史记录（只读，不再更新）

| 文档 | 说明 |
| --- | --- |
| [plans/2026-11-23-comprehensive-audit-and-upgrade-plan.md](plans/2026-11-23-comprehensive-audit-and-upgrade-plan.md) | 11-23 审计与升级方案，多数项已完成 |
| [plans/2026-11-23-phase1-decisions.md](plans/2026-11-23-phase1-decisions.md) | 上述方案的 Phase 1 决策记录 |
| [plans/2026-11-26-ai-chat-refactor-plan.md](plans/2026-11-26-ai-chat-refactor-plan.md) | AI 对话重构方案，OCR 等已落地，锚点未做 |
| [plans/2026-12-01-comprehensive-audit-and-upgrade-plan.md](plans/2026-12-01-comprehensive-audit-and-upgrade-plan.md) | 12-01 审计与升级方案，实施状态见文末 |
| [audits/2026-11-09-full-audit.md](audits/2026-11-09-full-audit.md) | 全量审计证据 |
| [audits/2026-11-22-api-docs-audit.md](audits/2026-11-22-api-docs-audit.md) | API 文档元数据审计 |
| [audits/2026-11-22-error-response-audit.md](audits/2026-11-22-error-response-audit.md) | 错误响应统一审计，AGENTS §3.4 引用 |
| [ui-audit-fix-report-2026-11-22.md](ui-audit-fix-report-2026-11-22.md) | UI 审查修复记录（70 项） |

## 约定

- 版本号：根/`apps/api`/`apps/web` 三处 `package.json` 与 CHANGELOG 同步；未发版内容写 `[Unreleased]`。
- 迁移编号：只增不改，当前最大 **128**，下一个 **129**；不在文档维护全量清单。
- 同一结论只保留一处：部署步骤进 `deployment.md`，协作约束进 `AGENTS.md`，能力清单进 `README.md`/`AI_FEATURES.md`。
