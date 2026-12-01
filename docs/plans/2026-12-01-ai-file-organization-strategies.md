# AI 文件整理功能 — 策略建议方案（待确认后实施）

- 日期：2026-12-01
- 状态：**已确认策略 D，并已实施**（2026-12-01）
- 范围：只讨论“如何整理文件”，不含隐私空间、相册/视频/音频/文档入口等其它线

> 结论先说：建议做 **策略 D「混合式 + 预览确认」**。它复用现有 `move_file / batch_move / rename_file / create_folder` 能力，先算方案给用户预览，确认后才执行；纯规则策略风险最低但价值有限，纯 AI 聚类成本高且不可解释。

---

## 1. 现有基础与限制（决定方案边界）

| 现有能力 | 位置 | 对整理的意义 |
| --- | --- | --- |
| 文件树 / 移动 / 重命名 / 批量操作 | `agentTools/fileops.ts`、`routes/batch.ts` | 执行层已具备，不需要新造写接口 |
| 文件元数据：名称、MIME、大小、时间、父目录、标签、AI 摘要 | `files` 表 | 规则整理可直接用 |
| 内容检索：FTS + Vectorize、`file_chunks` | `lib/ai/retrievalService.ts` | 语义整理可复用，不额外建索引 |
| AI 摘要 / 图片标签 | `lib/ai/features.ts` | 语义归类有现成输入 |
| 智能整理建议工具 | `agentTools/ai-enhance.ts#executeSmartOrganizeSuggest` | **当前实现有缺陷**：构造的文件列表把 `name/mimeType/parentId` 等全部写成空串，四个维度结果恒为空，等于没实现 |
| 回滚 | 无“整理批次”记录 | 任何自动移动都必须先补可回滚记录，否则不可接受 |

**关键约束**：整理会移动用户文件。没有预览、没有回滚、没有权限校验的自动整理不能上线。

---

## 2. 四种整理策略

### 策略 A — 规则整理（按文件类型）

- **判定**：`mimeType` 主类型（image/video/audio/document/spreadsheet/presentation/pdf/archive/code/other）。
- **目标结构**：
  ```
  /图片 /视频 /音频 /文档 /表格 /演示 /PDF /压缩包 /代码 /其他
  ```
- **执行**：为每个大类创建（或复用）文件夹 → `batch_move`。
- **优点**：可解释、零模型成本、结果稳定、秒级完成。
- **缺点**：只解决“类型混杂”，不解决命名混乱、主题分散；同类文件仍可能成百上千堆在一起。
- **适用**：根目录或某个“下载”目录里类型混杂、文件量 < 2000。
- **风险**：跨类型同名文件冲突（走现有 409 处理）；用户自定义目录被覆盖（只移动根目录/指定目录下的文件，不递归重排既有文件夹）。

### 策略 B — 时间整理（按年/月）

- **判定**：`createdAt`（或用户选择 `updatedAt`）。
- **目标结构**：`/2026/2026-12/...` 或 `/2026/12/...`。
- **执行**：建年/月子目录 → `batch_move`。
- **优点**：规则最简单、适合照片/截图/发票/合同归档；可解释。
- **缺点**：对“按用途组织”的用户是破坏；跨年项目会被拆散。
- **适用**：照片、截图、票据、自动下载目录。
- **风险**：时区差异导致跨日/跨月误判（统一用 UTC+8 展示，执行前预览显示目标月份）。

### 策略 C — 内容语义整理（AI 主题聚类）

- **判定**：对文件摘要/正文分块做 embedding，聚类（如按相似度阈值或 KMeans），再由模型为每簇起一个中文主题名。
- **目标结构**：`/主题-合同 /主题-项目A /主题-财务 /未归类`。
- **执行**：建主题文件夹 → `batch_move`；低置信度文件留在原地。
- **优点**：最贴近“AI 整理”的价值，能处理命名无关、主题相关的文件。
- **缺点**：模型成本随文件量线性增长；聚类结果不稳定（同批文件两次运行可能不同）；主题名可能泛化。
- **适用**：文档/笔记/报告类多、希望按项目或主题归档。
- **风险**：embedding 缺失（未索引）时退化为按摘要关键词；需要设置“最多移动比例”，避免整库大搬迁。

### 策略 D — 混合式 + 预览确认（推荐）

- **分层**：
  1. 先用**规则 A/B** 处理高确定性、低风险的部分（类型/时间）。
  2. 对剩余文件用**语义 C** 生成候选主题，但只在相似度高于阈值时给出。
  3. 所有动作先产出**整理计划（dry-run）**：每个文件 → 目标路径、依据、置信度。
  4. 用户在 UI 里勾选/剔除/改目标，确认后一次性执行。
  5. 执行前记录批次与源/目标路径，提供“撤销本次整理”。
- **优点**：兼顾可解释、成本可控、可回滚；用户保有最终控制权。
- **缺点**：实现量最大（预览 UI + 批次表 + 撤销）。
- **推荐理由**：符合本仓库“写操作需确认”的既有安全模型；不会出现“AI 把文件全搬乱”的事故。

---

## 3. 推荐实施蓝图（策略 D，确认后落地）

### 3.1 数据

新增迁移 `129_ai_organize_batches.sql`：

```sql
CREATE TABLE IF NOT EXISTS ai_organize_batches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  strategy TEXT NOT NULL,           -- by_type | by_time | by_semantic | mixed
  status TEXT NOT NULL DEFAULT 'preview', -- preview | applied | reverted | failed
  plan TEXT NOT NULL,               -- JSON: [{fileId, fromParentId, toFolderPath, reason, confidence}]
  created_at TEXT NOT NULL,
  applied_at TEXT,
  reverted_at TEXT
);
CREATE TABLE IF NOT EXISTS ai_organize_moves (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  from_parent_id TEXT,
  to_parent_id TEXT NOT NULL,
  old_name TEXT,
  new_name TEXT
);
```

### 3.2 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `POST` | `/api/ai/organize/preview` | 入参 `{ strategy, scopeFolderId?, recursive?, maxFiles? }`，返回计划，不写库（或写 preview 批次） |
| `POST` | `/api/ai/organize/apply` | 入参 `{ batchId, selectedFileIds }`，按计划执行移动/重命名，写 moves |
| `POST` | `/api/ai/organize/revert` | 入参 `{ batchId }`，按 moves 反向移动 |
| `GET` | `/api/ai/organize/batches` | 最近批次与状态 |

复用 `fileService.moveFile` / `createFolder` / `renameFile`，不新建底层写逻辑。

### 3.3 执行与安全

- 只处理 `userId` 本人、未删除、非文件夹（除非策略明确处理文件夹）。
- 目标文件夹不存在时创建；同名冲突沿用 `dbErrors` 的 409 语义，整理计划阶段就标红。
- 单次上限（默认 500 个文件）；超过要求分批，避免 Worker 超时。
- 语义策略每批最多消耗的 embedding/模型调用次数可配（`ai.organize.*`），超限只处理前 N 个。
- 整理批次与撤销记录写入审计日志。

### 3.4 前端

- 入口：文件页工具栏「AI 整理」+ 文件页根目录空状态引导。
- 流程：选择策略 → 预览表（目标路径可改、可取消勾选）→ 确认执行（`confirmAction`，level `danger` + impact）→ 完成 Toast + 「撤销」。
- 移动端：全屏 `MobileDialog` 承载预览表，单列卡片，触控目标 ≥44px；桌面端 `AppDialog` 宽版。
- 执行中展示进度；部分失败按文件列出原因，可只重试失败项。

### 3.5 测试

- 纯函数：策略计算（类型映射、月份归属、非法文件名、冲突检测）。
- 集成：preview 不写库；apply 后文件 parentId 正确；revert 后恢复原 parentId；跨用户文件不可见。
- 前端：策略选择、取消勾选、确认弹窗、失败提示。
- 多端：375px / 1024px 实点。

---

## 4. 已确认参数（2026-12-01）

1. 策略：**D 混合式**（规则打底 + AI 标签主题候选 + dry-run 预览 + 可撤销）。
2. 范围：**指定文件夹的直接子文件**。
3. **不重命名文件**，只移动。
4. 单次上限 **200**。

## 5. 实施结果

| 层 | 文件 |
| --- | --- |
| 迁移 | `apps/api/migrations/129_ai_organize_batches.sql`（batches / moves） |
| 服务 | `apps/api/src/lib/ai/organizeService.ts`（build plan / preview / apply / revert） |
| 接口 | `POST /api/ai/organize/preview`、`/apply`、`/revert`，`GET /api/ai/organize/batches` |
| 工具 | `smart_organize_suggest` 已改为真实查库并复用整理计划 |
| 前端 | `apps/web/src/components/ai/organize/AiOrganizeDialog.tsx`；文件页工具栏与移动端 FAB 入口 |
| 测试 | `apps/api/src/routes/aiOrganize.integration.test.ts`（6 项） |

安全边界：预览不移动；执行前二次确认；`ai_organize_moves` 支持撤销；跨用户 404；同批次只能执行一次。
