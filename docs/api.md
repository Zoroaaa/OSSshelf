# OSSshelf API 文档

> **本文档已迁移至自动生成的交互式页面，以下为快速导航。**

## 在线文档

| 文档                             | 地址             | 说明                                                            |
| -------------------------------- | ---------------- | --------------------------------------------------------------- |
| **统一 API 文档（Scalar）**      | `/api/docs`      | 所有 API 的交互式文档入口，推荐使用                             |
| **v1 RESTful API（Swagger UI）** | `/api/v1/docs`   | OpenAPI 3.1.0 规范自动生成，覆盖 files/folders/shares/search/me |
| **AI API 文档**                  | [API_AI.md](API_AI.md) | AI 接口明细（对话、配置、索引、OCR/转写、任务重试）      |
| **AI 能力说明**                  | [AI_FEATURES.md](AI_FEATURES.md) | AI 功能、模型与配额、已知边界                    |
| **API Key 指南**                 | [api-key-guide.md](api-key-guide.md) | 创建、权限范围与调用示例                      |

## 快速开始

### Base URL

```
https://your-api.workers.dev/api
```

### 认证方式

```http
# JWT Bearer Token
Authorization: Bearer <jwt-token>

# API Key（程序化访问）
X-API-Key: osk_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

### 健康检查

```http
GET /health
```

## API 分组概览

| 分组          | 路由前缀                                                     | 说明                                    |
| ------------- | ------------------------------------------------------------ | --------------------------------------- |
| Auth          | `/api/auth`                                                  | 用户认证 — 注册、登录、JWT、TOTP 两步验证 |
| Files         | `/api/files`                                                 | 文件管理 — CRUD、上传下载、预览、回收站 |
| Buckets       | `/api/buckets`                                               | 存储桶管理 — R2/S3/OSS/COS 等多厂商后端 |
| Share         | `/api/share`                                                 | 分享管理 — 下载分享、上传链接           |
| DirectLink    | `/api/direct`                                                | 文件直链 — 公开访问链接                 |
| Presign       | `/api/presign`                                               | 预签名上传/下载                         |
| Search        | `/api/search`                                                | 搜索 — 关键词、FTS5 全文、语义搜索      |
| Batch         | `/api/batch`                                                 | 批量操作 — 删除/移动/重命名/ZIP 打包下载 |
| Permissions   | `/api/permissions`                                           | 权限与标签管理                          |
| Groups        | `/api/groups`                                                | 用户组管理                              |
| Teams         | `/api/teams`                                                 | 团队协作 (v3.0)                         |
| Webhooks      | `/api/webhooks`                                              | 事件订阅与第三方集成                    |
| Tasks         | `/api/tasks`                                                 | 上传任务管理（分片上传）                |
| Downloads     | `/api/downloads`                                             | 离线下载任务                            |
| Preview       | `/api/preview`                                               | 多格式在线预览                          |
| Versions      | `/api/versions`                                              | 文件版本控制                            |
| Notes         | `/api/notes`                                                 | 文件笔记                                |
| Comments      | `/api/comments`                                              | 文件评论/批注、回复与解决状态（未发布）   |
| Tags          | `/api/permissions/tags*`                                     | 标签库、文件标签、批量操作与统计        |
| ApiKeys       | `/api/keys`                                                  | API Key 管理                            |
| Analytics     | `/api/analytics`                                             | 存储分析统计                            |
| Notifications | `/api/notifications`                                         | 通知系统                                |
| Admin         | `/api/admin`                                                 | 管理员接口（含后台 CORS 白名单配置）    |
| AI            | `/api/ai`, `/api/ai-config`, `/api/ai-chat`, `/api/ai/usage` | AI 功能（含 OCR、失败任务重试）         |
| Socle         | `/api/socle`                                                 | 管理员：Socle 组件包集成状态与在线安装 / 更新 / 卸载 |
| Telegram      | `/api/telegram`                                              | Telegram Bot 集成                       |
| Migrate       | `/api/migrate`                                               | 跨存储桶数据迁移                        |
| Cron          | `/cron`                                                      | 定时清理任务                            |
| WebDAV        | `/dav`                                                       | 标准 WebDAV 协议                        |

### 统一响应格式

```json
// 成功
{ "success": true, "data": { ... } }

// 错误（统一由 middleware/error.ts 产出）
{ "success": false, "error": { "code": "F404", "name": "FILE_NOT_FOUND", "message": "…", "requestId": "…", "timestamp": "…" } }
```

### Socle 客户端管理接口

仅管理员（`requireAdmin`）可调用，供控制台远程管理组件通过同源 Bearer 调用；成功统一返回 `{ success: true, data }`：

- `GET /api/socle/manager`：读取控制台 `/client-manager/manifest.json`，返回管理组件版本与脚本地址。
- `GET /api/socle/overview`：返回代码包版本（来自 `vendor/socle/socle-lock.json` 与注册中心索引对比）、声明式组件包（内置与 D1 安装覆盖）及注册中心可用包列表；控制台不可达时仍返回本地状态并带错误信息。
- `POST /api/socle/sync`：一键同步声明式组件包，把内置与已安装包逐个升级到注册中心最新兼容非插件版本（不降级、单个失败不影响其余），返回 `{ overview, sync: { items, updated, upToDate, skipped, failed } }`；有更新时写审计日志。
- `POST /api/socle/packages/install`：`{ name, version? }` 安装注册中心 manifest-only 组件包（缺省最新兼容非插件版本），写 D1 `socle_component_packages` 并返回最新概览。
- `POST /api/socle/packages/update`：`{ name, version? }` 更新已有组件包或覆盖内置包，拒绝同版本与降级。
- `DELETE /api/socle/packages?name=<包名>`：卸载动态安装的组件包，或移除内置包的覆盖版本恢复内置。

拒绝声明代码插件的包、与宿主 `specVersion` 主版本不兼容的版本与组件 id 冲突（409）；所有变更写审计日志。`@socle/*` 代码包不在此接口更新，客户端部署构建时会自动执行 `socle:auto-sync`（`scripts/socle-sync.mjs --if-outdated --auto-install --soft`）检查并跟随控制台最新启用版本。

---

> 详细接口说明请访问 **[/api/docs](/api/docs)** 查看交互式文档。
