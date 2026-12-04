/**
 * ai.ts
 *
 * AI 功能集 API 服务层
 *
 * 包含模块：
 * - 核心：状态检查 / 语义搜索 / 摘要生成 / 图片标签 / 重命名建议 / 向量化索引
 * - 批量处理：批量摘要 / 批量标签 / 选中文件处理
 * - 索引诊断：统计 / 向量列表 / 诊断 / 样本详情
 * - config：模型 CRUD / 提供商管理 / 连接测试 / 特征配置 / 系统配置 / Workers AI 目录
 * - chatSession：会话 CRUD / Agent WebSocket 连接票据 / 标题生成 / 记忆管理
 * - memories：长期记忆列表 / 删除
 */

import api from './api-client';
import type { ApiResponse, FileItem } from '@osshelf/shared';

// ══════════════════════════════════════════════════════════════════════════════
// 类型定义 — AI 核心状态 & 任务
// ══════════════════════════════════════════════════════════════════════════════

/** AI 功能总开关状态 */
export interface AIStatus {
  configured: boolean;
  queueConfigured?: boolean;
  features: {
    semanticSearch: boolean;
    summary: boolean;
    imageTags: boolean;
    renameSuggest: boolean;
  };
}

/** AI 摘要结果 */
export interface AISummaryResult {
  summary: string;
  cached: boolean;
}

/** 任务编排：Run / Step（与后端 ai_task_* 表一致） */
export interface AiTaskStep {
  id: string;
  runId: string;
  stepIndex: number;
  title: string;
  toolName: string | null;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'awaiting_approval';
  error: string | null;
  attempts: number;
  updatedAt: string;
}

export interface AiTaskRun {
  id: string;
  sessionId: string;
  userId: string;
  goal: string;
  status: 'running' | 'awaiting_approval' | 'succeeded' | 'failed' | 'cancelled';
  currentStepId: string | null;
  totalSteps: number;
  completedSteps: number;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiTaskRunView {
  run: AiTaskRun;
  steps: AiTaskStep[];
}

/** 工具目录（GET /api/ai-chat/tools）：展示元数据由后端定义派生 */
export interface AiToolCatalogEntry {
  name: string;
  label: string;
  category: string;
  description: string;
}

export interface AiToolCatalog {
  tools: AiToolCatalogEntry[];
  categories: Array<{ name: string; count: number }>;
}

/** 非管理员可读的生效配置（GET /api/ai-config/effective） */
export interface AiEffectiveConfig {
  ui: {
    connectTimeoutMs: number;
    identityWaitMs: number;
    maxQueryLength: number;
    suggestions: string[];
    capabilityTags: string[];
  };
  agent: {
    ticketTtlMs: number;
    streamStallTimeoutMs: number;
    maxContextFiles: number;
    maxToolDefinitions: number;
    contextTopK: number;
  };
}

/** AI 图片标签结果 */
export interface AIImageTagResult {
  tags: string[];
  caption?: string;
}

/** AI 重命名建议 */
export interface AIRenameSuggestion {
  suggestions: string[];
}

/** 向量化索引任务 */
export interface AIIndexTask {
  id: string;
  status: 'running' | 'completed' | 'failed' | 'idle' | 'cancelled';
  total: number;
  processed: number;
  failed: number;
  startedAt?: string;
  completedAt?: string;
  updatedAt?: string;
  error?: string;
}

/** 批量摘要任务 */
export interface AISummarizeTask {
  id: string;
  status: 'running' | 'completed' | 'failed' | 'idle' | 'cancelled';
  total: number;
  processed: number;
  failed: number;
  startedAt?: string;
  completedAt?: string;
  updatedAt?: string;
  error?: string;
}

/** 批量标签任务 */
export interface AITagsTask {
  id: string;
  status: 'running' | 'completed' | 'failed' | 'idle' | 'cancelled';
  total: number;
  processed: number;
  failed: number;
  startedAt?: string;
  completedAt?: string;
  updatedAt?: string;
  error?: string;
}

/** 索引统计 */
export interface AIIndexStats {
  editable: { total: number; noSummary: number; notIndexed: number };
  image: { total: number; noTags: number; notIndexed: number };
  audio: { total: number; noSummary: number; notIndexed: number };
  other: { total: number; notIndexed: number };
}

/** 索引样本详情 */
export interface AIIndexSample {
  file: { id: string; name: string; mimeType: string | null; vectorIndexedAt: string | null; aiSummary: string | null };
  chunkCount?: number;
  vectorize: { found: boolean; metadata: Record<string, unknown> | null } | null;
  indexedText: string;
}

/** 向量条目 */
export interface VectorItem {
  id: string;
  name: string;
  mimeType: string | null;
  size: number | null;
  vectorIndexedAt: string | null;
  aiSummary: string | null;
  chunkCount?: number;
  indexedTextLength: number;
  indexedTextPreview: string;
}

/** 向量列表响应 */
export interface VectorListResponse {
  vectors: VectorItem[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

/** 可执行 AI 建议 */
export interface AiSuggestionActionItem {
  label: string;
  args: Record<string, unknown>;
}

export interface AiSuggestionAction {
  id: string;
  label: string;
  toolName: string;
  items: AiSuggestionActionItem[];
  destructive: boolean;
  estimatedAiCalls: number;
}

export interface AiSuggestion {
  id: string;
  category: 'metadata' | 'index' | 'storage' | 'security' | 'trash' | 'notification';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  description: string;
  reason: string;
  count: number;
  targets: Array<{ id: string; label: string }>;
  actions: AiSuggestionAction[];
}

export interface AiSuggestionReport {
  generatedAt: string;
  counts: { total: number; warning: number; critical: number };
  suggestions: AiSuggestion[];
}

export interface AiSuggestionApplyResult {
  successCount: number;
  failCount: number;
  results: Array<{ toolName: string; label: string; ok: boolean; result: unknown }>;
}

/** AI 文件整理 */
export interface OrganizePlanItem {
  fileId: string;
  fileName: string;
  mimeType: string | null;
  fromParentId: string | null;
  targetFolderName: string;
  reason: string;
  confidence: 'high' | 'medium';
  conflict: boolean;
}

export interface OrganizePreviewResult {
  batchId: string;
  strategy: 'mixed' | 'by_type' | 'by_time';
  scopeFolderId: string | null;
  status: 'preview';
  scannedCount: number;
  plannedCount: number;
  skippedCount: number;
  targetFolders: Array<{ name: string; count: number }>;
  items: OrganizePlanItem[];
}

export interface OrganizeApplyResult {
  batchId: string;
  successCount: number;
  failCount: number;
  createdFolders: number;
  failures: Array<{ fileId: string; fileName: string; error: string }>;
}

export interface OrganizeRevertResult {
  batchId: string;
  successCount: number;
  failCount: number;
  failures: Array<{ fileId: string; error: string }>;
}

export interface OrganizeBatchSummary {
  id: string;
  strategy: string;
  scopeFolderId: string | null;
  status: 'preview' | 'applied' | 'reverted' | 'failed';
  plannedCount: number;
  createdAt: string;
  appliedAt: string | null;
  revertedAt: string | null;
}

// ══════════════════════════════════════════════════════════════════════════════
// 类型定义 — AI 配置相关（模型/提供商/系统配置）
// ══════════════════════════════════════════════════════════════════════════════

/** 系统配置 UI 元数据 */
export interface AiConfigUiMeta {
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  multiline?: boolean;
  rows?: number;
  options?: Array<{ label: string; value: string }>;
  advanced?: boolean;
}

/** AI 系统配置项 */
export interface AiSystemConfigItem {
  id: string;
  key: string;
  category: string;
  label: string;
  description: string | null;
  valueType: 'string' | 'number' | 'boolean' | 'json';
  stringValue: string | null;
  numberValue: number | null;
  booleanValue: boolean;
  jsonValue: string | null;
  defaultValue: string;
  isSystem: boolean;
  isEditable: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  ui?: AiConfigUiMeta;
}

export type AiProviderProtocol = 'openai_compatible' | 'anthropic';
export type AiProviderKind = AiProviderProtocol | 'workers_ai';

/** 供应商预设（代码目录，不是用户连接） */
export interface AiProviderPreset {
  id: string;
  name: string;
  kind: AiProviderKind;
  protocol: AiProviderProtocol | null;
  baseUrl: string;
  docsUrl: string;
  logoUrl?: string;
  requiresApiKey: boolean;
  metadataProviderId?: string;
  defaultInput: string[];
  description: string;
  thinkingConfig?: Record<string, unknown>;
  /** 来自 models.dev 目录（非内置预设）：协议允许修改并需提交给后端 */
  isCatalogBased?: boolean;
}

/** 用户级供应商连接 */
export interface AiProviderConnection {
  id: string;
  userId: string | null;
  name: string;
  protocol: AiProviderProtocol;
  apiEndpoint: string | null;
  presetId: string | null;
  logoUrl: string | null;
  description: string | null;
  thinkingConfig: string | null;
  hasApiKey: boolean;
  hasHeaders: boolean;
  defaultInput: string;
  isDefault: boolean;
  isActive: boolean;
  sortOrder: number;
  modelsSyncedAt: string | null;
  modelCount: number;
  /** 端点安全风险标记：insecure_transport / private_network / endpoint_invalid */
  securityWarnings: string[];
  createdAt: string;
  updatedAt: string;
}

/** 创建/更新供应商参数 */
export interface CreateAiProviderParams {
  presetId?: string;
  name?: string;
  protocol?: AiProviderProtocol;
  apiEndpoint?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  thinkingConfig?: string;
  description?: string;
  isDefault?: boolean;
  isActive?: boolean;
  sortOrder?: number;
  clearApiKey?: boolean;
  clearHeaders?: boolean;
}

/** 供应商 /models 发现结果 */
export interface AiDiscoveredModel {
  id: string;
  name: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputModalities: string[];
  capabilities: string[];
  pricing?: { input?: number; output?: number; reasoning?: number; cacheRead?: number };
  supportsThinking: boolean;
  status?: 'alpha' | 'beta' | 'deprecated';
  source: 'models.dev' | 'provider' | 'manual';
  added?: boolean;
}

export interface AiDiscoveryResult {
  models: AiDiscoveredModel[];
  source: 'live' | 'cache';
  fetchedAt: string;
}

/** AI 模型 */
export interface AiModel {
  id: string;
  userId: string;
  name: string;
  provider: 'workers_ai' | 'openai_compatible' | 'anthropic';
  protocol?: 'workers_ai' | 'openai_compatible' | 'anthropic';
  providerId?: string;
  providerName?: string;
  modelId: string;
  apiEndpoint?: string;
  hasApiKey?: boolean;
  isActive: boolean;
  capabilities: string[];
  contextWindow?: number;
  maxOutputTokens?: number;
  inputModalities?: string[];
  pricing?: { input?: number; output?: number; reasoning?: number; cacheRead?: number };
  metadataSource?: string;
  temperature: number;
  systemPrompt?: string;
  createdAt: string;
  updatedAt: string;
  supportsThinking?: boolean;
  thinkingParamFormat?: 'object' | 'boolean' | 'string' | '';
  thinkingParamName?: string;
  thinkingEnabledValue?: string;
  thinkingDisabledValue?: string;
  thinkingNestedKey?: string;
  disableThinkingForFeatures?: string;
  isReadonly?: boolean;
  sortOrder?: number;
}

/** 批量可用性/延迟探测（不做质量评分） */
export interface AiProbeRunSummary {
  id: string;
  status: string;
  repeats: number;
  modelCount: number;
  completedCount: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface AiProbeModelAggregate {
  modelRowId: string;
  modelKey: string;
  modelName: string;
  provider: string;
  total: number;
  okCount: number;
  successRate: number;
  latencyP50: number | null;
  latencyP95: number | null;
  ttftP50: number | null;
  ttftP95: number | null;
  avgInputTokens: number;
  avgOutputTokens: number;
  lastError: string | null;
}

export interface AiProbeRunDetail {
  run: AiProbeRunSummary;
  models: AiProbeModelAggregate[];
}

export interface AiModelRankingEntry {
  modelKey: string;
  displayName?: string;
  score: number;
  rank?: number;
  votes?: number;
}

export interface AiModelRankingMatch {
  modelRowId: string;
  modelId: string;
  modelName: string;
  ranking: AiModelRankingEntry;
}

/** 外部榜单快照状态（runtime = 已通过设置页导入；bundled = 内置空快照） */
export interface AiModelRankingStatus {
  enabled: boolean;
  origin: 'runtime' | 'bundled';
  source: string;
  asOf: string | null;
  fetchedAt: string | null;
  entryCount: number;
}

export interface AiModelRankingImportPayload {
  entries: unknown[];
  source?: string;
  asOf?: string;
}

/** 创建 AI 模型参数 */
export interface CreateAiModelParams {
  name?: string;
  provider?: 'workers_ai' | 'openai_compatible' | 'anthropic';
  providerId?: string | null;
  modelId: string;
  capabilities?: string[];
  temperature?: number;
  systemPrompt?: string;
  isActive?: boolean;
  supportsThinking?: boolean;
  thinkingParamFormat?: 'object' | 'boolean' | 'string' | '';
  thinkingParamName?: string;
  thinkingEnabledValue?: string;
  thinkingDisabledValue?: string;
  thinkingNestedKey?: string;
  disableThinkingForFeatures?: string;
  sortOrder?: number;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputModalities?: string[];
}

/** Workers AI 内置模型 */
export interface AiWorkersAiModel {
  id: string;
  name: string;
  capabilities: string[];
  description: string;
}

/** Workers AI 目录中的模型参数（如 context_window / price） */
export interface AiWorkersAiModelProperty {
  key: string;
  value: string;
}

/** Workers AI 实时目录模型 */
export interface AiWorkersAiCatalogModel {
  id: string;
  name: string;
  description: string;
  task: string;
  capabilities: string[];
  properties: AiWorkersAiModelProperty[];
  pricing: string | null;
  beta: boolean;
  deprecated: boolean;
}

/** Workers AI 目录（live = 官方 API 实时同步；fallback = 内置兜底清单） */
export interface AiWorkersAiCatalog {
  source: 'live' | 'fallback';
  configured: boolean;
  fetchedAt: string | null;
  error?: string;
  /** 未注入的 Worker 运行时变量 */
  missing: string[];
  models: AiWorkersAiCatalogModel[];
}

/** models.dev 运行时快照状态 */
export interface AiCatalogStatus {
  source: 'runtime' | 'bundled';
  installed: boolean;
  fetchedAt: string | null;
  generatedAt: string | null;
  providerCount: number;
  modelCount: number;
}

/** models.dev 目录项：新建供应商时可直接选取 */
export interface AiCatalogProvider {
  id: string;
  name: string;
  api?: string;
  doc?: string;
  npm?: string;
  env: string[];
  modelCount: number;
  logoUrl: string;
  hasPreset: boolean;
}

/** AI 配置总览状态 */
export interface AiConfigStatus {
  configured: boolean;
  queueConfigured?: boolean;
  activeModel: { id: string; name: string; provider: string; modelId: string } | null;
  totalModels: number;
  features: { workersAi: boolean; customApi: boolean; chat: boolean; embedding: boolean };
}

// ══════════════════════════════════════════════════════════════════════════════
// 类型定义 — AI 聊天会话相关
// ══════════════════════════════════════════════════════════════════════════════

/** AI 聊天会话 */
export interface AiChatSession {
  id: string;
  userId: string;
  title: string;
  modelId?: string;
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
  lastToolCallCount?: number;
  totalTokensUsed?: number;
}

// ══════════════════════════════════════════════════════════════════════════════
// AI — 核心 API
// ══════════════════════════════════════════════════════════════════════════════

/** 摘要/视觉等模型调用可能超过默认 60s，客户端需比服务端超时（最高 120s）留出余量 */
const AI_LONG_REQUEST_TIMEOUT_MS = 150_000;

export const aiApi = {
  getStatus: () => api.get<ApiResponse<AIStatus>>('/api/ai/status'),

  // ── AI 功能调用 ──
  search: (query: string, options?: { limit?: number; threshold?: number; mimeType?: string }) =>
    api.post<ApiResponse<FileItem[]>>('/api/ai/search', { query, ...options }),
  summarize: (fileId: string, force = false) =>
    api.post<ApiResponse<AISummaryResult>>(
      `/api/ai/summarize/${fileId}${force ? '?force=1' : ''}`,
      {},
      { timeout: AI_LONG_REQUEST_TIMEOUT_MS }
    ),
  generateTags: (fileId: string) =>
    api.post<ApiResponse<AIImageTagResult>>(`/api/ai/tags/${fileId}`, {}, { timeout: AI_LONG_REQUEST_TIMEOUT_MS }),
  suggestRename: (fileId: string) =>
    api.post<ApiResponse<AIRenameSuggestion>>(
      `/api/ai/rename-suggest/${fileId}`,
      {},
      { timeout: AI_LONG_REQUEST_TIMEOUT_MS }
    ),
  suggestFileName: (params: { content: string; mimeType?: string | null; extension?: string }) =>
    api.post<ApiResponse<AIRenameSuggestion>>('/api/ai/name-suggest', params, {
      timeout: AI_LONG_REQUEST_TIMEOUT_MS,
    }),

  // ── 向量化索引 ──
  indexAll: () => api.post<ApiResponse<{ message: string; task: AIIndexTask }>>('/api/ai/index/all'),
  getIndexStatus: () => api.get<ApiResponse<AIIndexTask>>('/api/ai/index/status'),
  cancelIndexTask: () => api.delete<ApiResponse<{ message: string; task: AIIndexTask }>>('/api/ai/index/task'),
  /** 任务失败明细（按文件给出错误原因，便于排查） */
  getFailedTaskItems: (taskId: string, limit = 50) =>
    api.get<
      ApiResponse<{
        taskId: string;
        taskError: string | null;
        taskStatus: string;
        items: Array<{
          fileId: string;
          fileName: string;
          error: string;
          attempts: number;
          updatedAt: string;
        }>;
      }>
    >('/api/ai/tasks/failed-items', { params: { taskId, limit } }),
  retryFailedTaskItems: (taskId: string, fileIds?: string[]) =>
    api.post<ApiResponse<{ retried: number }>>('/api/ai/tasks/retry-failed', { taskId, fileIds }),
  ocr: (fileId: string) => api.post<ApiResponse<{ text: string; cached: boolean }>>(`/api/ai/ocr/${fileId}`),
  transcribe: (fileId: string) =>
    api.post<ApiResponse<{ text: string; cached: boolean }>>(`/api/ai/transcribe/${fileId}`),
  deleteIndex: (fileId: string) => api.delete<ApiResponse<{ message: string }>>(`/api/ai/index/${fileId}`),
  /** 单文件重新索引：摘要/标签/OCR/转写更新后同步向量库 */
  reindexFile: (fileId: string) =>
    api.post<ApiResponse<{ message: string; task: AIIndexTask }>>(`/api/ai/index/${fileId}`),

  // ── 批量处理 ──
  summarizeBatch: () => api.post<ApiResponse<{ message: string; task: AISummarizeTask }>>('/api/ai/summarize/batch'),
  rebuildSummaries: () =>
    api.post<ApiResponse<{ message: string; task: AISummarizeTask }>>('/api/ai/summarize/rebuild'),
  getSummarizeTask: () => api.get<ApiResponse<AISummarizeTask>>('/api/ai/summarize/task'),
  cancelSummarizeTask: () =>
    api.delete<ApiResponse<{ message: string; task: AISummarizeTask }>>('/api/ai/summarize/batch'),
  tagsBatch: () => api.post<ApiResponse<{ message: string; task: AITagsTask }>>('/api/ai/tags/batch'),
  rebuildTags: () =>
    api.post<ApiResponse<{ message: string; task: AITagsTask }>>('/api/ai/tags/rebuild'),
  getTagsTask: () => api.get<ApiResponse<AITagsTask>>('/api/ai/tags/task'),
  cancelTagsTask: () => api.delete<ApiResponse<{ message: string; task: AITagsTask }>>('/api/ai/tags/batch'),

  /** 对选中的文件执行批量处理（摘要 + 标签） */
  processSelected: (params: { fileIds: string[]; types: ('summary' | 'tags')[] }) =>
    api.post<
      ApiResponse<{
        message: string;
        task: AIIndexTask;
        summaryCount: number;
        tagsCount: number;
      }>
    >('/api/ai/process-selected', params),

  // ── 索引诊断 & 管理 ──
  getIndexStats: () => api.get<ApiResponse<AIIndexStats>>('/api/ai/index/stats'),
  rebuildIndex: () => api.post<ApiResponse<{ message: string; task: AIIndexTask }>>('/api/ai/index/rebuild'),
  getVectors: (params?: { page?: number; pageSize?: number; search?: string }) =>
    api.get<ApiResponse<VectorListResponse>>('/api/ai/index/vectors', { params }),
  deleteVectorsBatch: (fileIds: string[]) =>
    api.post<ApiResponse<{ deleted: number }>>('/api/ai/index/vectors/batch-delete', { fileIds }),
  deleteAllVectors: () => api.delete<ApiResponse<{ deleted: number }>>('/api/ai/index/vectors/all'),
  getIndexSample: (fileId: string) => api.get<ApiResponse<AIIndexSample>>(`/api/ai/index/sample/${fileId}`),

  // ═══════════════════════════════════════════════════════════════════════════
  // config — AI 模型 / 提供商 / 系统配置 / 特征配置
  // ═══════════════════════════════════════════════════════════════════════════

  config: {
    /** 前端行为所需的生效配置（超时/上限/推荐语），非管理员可读 */
    getEffective: () => api.get<ApiResponse<AiEffectiveConfig>>('/api/ai-config/effective'),
    getModels: (capability?: 'chat' | 'vision' | 'embedding') =>
      api.get<ApiResponse<AiModel[]>>('/api/ai-config/models', { params: capability ? { capability } : {} }),
    createModel: (data: CreateAiModelParams) => api.post<ApiResponse<AiModel>>('/api/ai-config/models', data),
    updateModel: (modelId: string, data: Partial<CreateAiModelParams>) =>
      api.put<ApiResponse<AiModel>>(`/api/ai-config/models/${modelId}`, data),
    deleteModel: (modelId: string) => api.delete<ApiResponse<{ message: string }>>(`/api/ai-config/models/${modelId}`),
    activateModel: (modelId: string) =>
      api.post<ApiResponse<{ message: string; activeModelId: string }>>(`/api/ai-config/models/${modelId}/activate`),
    getProviders: () =>
      api.get<ApiResponse<{ presets: AiProviderPreset[]; connections: AiProviderConnection[] }>>(
        '/api/ai-config/providers'
      ),
    getProviderConnections: () => api.get<ApiResponse<AiProviderConnection[]>>('/api/ai-config/ai-providers'),
    createProvider: (data: CreateAiProviderParams) =>
      api.post<ApiResponse<AiProviderConnection>>('/api/ai-config/providers', data),
    updateProvider: (providerId: string, data: Partial<CreateAiProviderParams>) =>
      api.put<ApiResponse<AiProviderConnection>>(`/api/ai-config/providers/${providerId}`, data),
    deleteProvider: (providerId: string, cascade = false) =>
      api.delete<ApiResponse<{ message: string; deletedModels: number }>>(
        `/api/ai-config/providers/${providerId}${cascade ? '?cascade=1' : ''}`
      ),
    setDefaultProvider: (providerId: string) =>
      api.post<ApiResponse<{ message: string; providerId: string }>>(
        `/api/ai-config/providers/${providerId}/set-default`
      ),
    testProvider: (providerId: string) =>
      api.post<ApiResponse<{ valid: boolean; latencyMs: number; modelCount: number; error?: string }>>(
        `/api/ai-config/providers/${providerId}/test`
      ),
    discoverProviderModels: (providerId: string, refresh = false) =>
      api.post<ApiResponse<AiDiscoveryResult>>(
        `/api/ai-config/providers/${providerId}/discover${refresh ? '?refresh=1' : ''}`
      ),
    getProviderModels: (providerId: string, refresh = false) =>
      api.get<ApiResponse<AiDiscoveryResult>>(
        `/api/ai-config/providers/${providerId}/models${refresh ? '?refresh=1' : ''}`
      ),
    importProviderModels: (providerId: string, modelIds: string[]) =>
      api.post<ApiResponse<{ created: number; skipped: number }>>(`/api/ai-config/providers/${providerId}/models`, {
        modelIds,
      }),
    /** Workers AI 实时模型目录（含参数/价格，未配置凭据时回退内置清单） */
    getWorkersAiModels: (refresh = false) =>
      api.get<ApiResponse<AiWorkersAiCatalog>>('/api/ai-config/workers-ai/models', {
        params: refresh ? { refresh: '1' } : {},
      }),
    getStatus: () => api.get<ApiResponse<AiConfigStatus>>('/api/ai-config/status'),
    getCatalogProviders: () =>
      api.get<ApiResponse<AiCatalogProvider[]>>('/api/ai-config/catalog-providers'),
    getCatalogStatus: () => api.get<ApiResponse<AiCatalogStatus>>('/api/ai-config/catalog-status'),
    syncCatalog: () => api.post<ApiResponse<AiCatalogStatus>>('/api/ai-config/catalog-sync'),
    resetCatalog: () => api.delete<ApiResponse<AiCatalogStatus>>('/api/ai-config/catalog-snapshot'),
    probeBatch: (data: { modelIds: string[]; repeats?: number }) =>
      api.post<ApiResponse<AiProbeRunSummary>>('/api/ai-config/models/probe-batch', data, {
        timeout: AI_LONG_REQUEST_TIMEOUT_MS,
      }),
    getProbeRun: (runId: string) =>
      api.get<ApiResponse<AiProbeRunDetail>>(`/api/ai-config/models/probe-runs/${runId}`),
    getModelRankings: () =>
      api.get<
        ApiResponse<{
          enabled: boolean;
          origin: 'runtime' | 'bundled';
          source: string;
          asOf: string | null;
          fetchedAt: string | null;
          entryCount: number;
          matches: AiModelRankingMatch[];
        }>
      >('/api/ai-config/models/rankings'),
    getModelRankingStatus: () =>
      api.get<ApiResponse<AiModelRankingStatus>>('/api/ai-config/models/rankings/status'),
    importModelRankings: (payload: AiModelRankingImportPayload) =>
      api.post<ApiResponse<AiModelRankingStatus>>('/api/ai-config/models/rankings/import', payload),
    fetchModelRankings: (payload: { url: string; source?: string; asOf?: string }) =>
      api.post<ApiResponse<AiModelRankingStatus>>('/api/ai-config/models/rankings/fetch', payload, {
        timeout: AI_LONG_REQUEST_TIMEOUT_MS,
      }),
    resetModelRankings: () =>
      api.delete<ApiResponse<AiModelRankingStatus>>('/api/ai-config/models/rankings/snapshot'),
    testModel: (data: { modelId?: string; providerId?: string }) =>
      api.post<ApiResponse<{ valid: boolean; response?: string; model?: string; latencyMs?: number; error?: string }>>(
        '/api/ai-config/test',
        data,
        { timeout: AI_LONG_REQUEST_TIMEOUT_MS }
      ),

    // ── 特征配置（摘要/图片说明/标签/重命名提示词）──
    getFeatureConfig: () =>
      api.get<
        ApiResponse<{
          summary: string | null;
          imageCaption: string | null;
          imageTag: string | null;
          rename: string | null;
          ocr: string | null;
        }>
      >('/api/ai-config/feature-config'),
    saveFeatureConfig: (data: {
      summary?: string | null;
      imageCaption?: string | null;
      imageTag?: string | null;
      rename?: string | null;
      ocr?: string | null;
    }) => api.put<ApiResponse<{ message: string; config: any }>>('/api/ai-config/feature-config', data),

    // ── 系统配置 ──
    getSystemConfig: () => api.get<ApiResponse<AiSystemConfigItem[]>>('/api/ai-config/system-config'),
    updateSystemConfig: (key: string, value: unknown) =>
      api.put<ApiResponse<{ message: string; key: string }>>(`/api/ai-config/system-config/${key}`, { value }),
    resetSystemConfig: (key: string) =>
      api.post<ApiResponse<{ message: string; key: string }>>(`/api/ai-config/system-config/${key}/reset`),
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // usage — AI 用量统计
  // ═══════════════════════════════════════════════════════════════════════════

  usage: {
    getSummary: (days = 7) =>
      api.get<
        ApiResponse<{
          days: number;
          totals: { inputTokens: number; outputTokens: number; requests: number };
          byDay: Array<{ day: string; inputTokens: number; outputTokens: number; requests: number }>;
          byModel: Array<{ modelId: string; inputTokens: number; outputTokens: number; requests: number }>;
          byFeature: Array<{ feature: string; inputTokens: number; outputTokens: number; requests: number }>;
        }>
      >(`/api/ai/usage/summary?days=${days}`),
    getQuota: () =>
      api.get<
        ApiResponse<{
          allowed: boolean;
          reason?: string;
          usedTokens: number;
          tokenLimit: number;
          usedRequests: number;
          requestLimit: number;
          minuteRequests: number;
          minuteLimit: number;
        }>
      >('/api/ai/usage/quota'),
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // chatSession — AI 聊天会话管理
  // ═══════════════════════════════════════════════════════════════════════════

  chatSession: {
    getSessions: () => api.get<ApiResponse<AiChatSession[]>>('/api/ai-chat/sessions'),
    createSession: (data: { id?: string; title?: string; modelId?: string }) =>
      api.post<ApiResponse<AiChatSession>>('/api/ai-chat/sessions', data),
    /** title / modelId 至少给一个；modelId 用于记住该会话最后使用的模型 */
    updateSession: (sessionId: string, data: { title?: string; modelId?: string }) =>
      api.put<ApiResponse<AiChatSession>>(`/api/ai-chat/sessions/${sessionId}`, data),
    deleteSession: (sessionId: string) =>
      api.delete<ApiResponse<{ message: string }>>(`/api/ai-chat/sessions/${sessionId}`),
    deleteAllSessions: () => api.delete<ApiResponse<{ deleted: number }>>('/api/ai-chat/sessions'),

    /** 首轮对话后生成标题（失败时后端返回原标题） */
    generateTitle: (sessionId: string) =>
      api.post<ApiResponse<{ id: string; title: string }>>(
        `/api/ai-chat/sessions/${sessionId}/title`,
        {},
        { timeout: AI_LONG_REQUEST_TIMEOUT_MS }
      ),

    /** 导出会话为 Markdown 文件 */
    exportMarkdown: (sessionId: string) =>
      api.get<Blob>(`/api/ai-chat/sessions/${sessionId}/export`, { responseType: 'blob' }),

    /** 工具目录：label/category 由后端 TOOL_DEFINITIONS 派生 */
    getTools: () => api.get<ApiResponse<AiToolCatalog>>('/api/ai-chat/tools'),

    /** 当前会话进行中的任务（计划条） */
    getActiveRun: (sessionId: string) =>
      api.get<ApiResponse<AiTaskRunView | null>>(`/api/ai-chat/sessions/${sessionId}/run`),

    getRun: (runId: string) => api.get<ApiResponse<AiTaskRunView>>(`/api/ai-chat/runs/${runId}`),

    /** 续跑：把中断步骤退回 pending，返回应发送的续跑消息 */
    resumeRun: (runId: string) =>
      api.post<ApiResponse<{ run: AiTaskRun; steps: AiTaskStep[]; resumeMessage: string }>>(
        `/api/ai-chat/runs/${runId}/resume`,
        {}
      ),

    /** 换取 Agent WebSocket 票据 */
    wsTicket: async (
      sessionId: string
    ): Promise<{ ticket: string; agent: string; name: string; expiresIn: number } | null> => {
      try {
        const res = await api.post<ApiResponse<{ ticket: string; agent: string; name: string; expiresIn: number }>>(
          '/api/ai-chat/ws-ticket',
          { sessionId }
        );
        return res.data?.data ?? null;
      } catch {
        return null;
      }
    },
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // suggestions — 可执行 AI 建议
  // ═══════════════════════════════════════════════════════════════════════════

  suggestions: {
    list: () => api.get<ApiResponse<AiSuggestionReport>>('/api/ai/suggestions'),
    apply: (data: { toolName: string; items: Array<Record<string, unknown>>; confirm?: boolean }) =>
      api.post<ApiResponse<AiSuggestionApplyResult>>('/api/ai/suggestions/apply', data, {
        timeout: AI_LONG_REQUEST_TIMEOUT_MS,
      }),
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // organize — AI 文件整理（预览 / 执行 / 撤销）
  // ═══════════════════════════════════════════════════════════════════════════

  organize: {
    preview: (data: { scopeFolderId?: string | null; strategy?: 'mixed' | 'by_type' | 'by_time'; maxFiles?: number }) =>
      api.post<ApiResponse<OrganizePreviewResult>>('/api/ai/organize/preview', data, {
        timeout: AI_LONG_REQUEST_TIMEOUT_MS,
      }),
    apply: (data: { batchId: string; selectedFileIds?: string[] }) =>
      api.post<ApiResponse<OrganizeApplyResult>>('/api/ai/organize/apply', data, {
        timeout: AI_LONG_REQUEST_TIMEOUT_MS,
      }),
    revert: (batchId: string) =>
      api.post<ApiResponse<OrganizeRevertResult>>('/api/ai/organize/revert', { batchId }, {
        timeout: AI_LONG_REQUEST_TIMEOUT_MS,
      }),
    batches: () => api.get<ApiResponse<OrganizeBatchSummary[]>>('/api/ai/organize/batches'),
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // memories — AI 记忆管理
  // ═══════════════════════════════════════════════════════════════════════════

  memories: {
    list: (params?: { type?: string; limit?: number; offset?: number }) =>
      api.get<
        ApiResponse<{
          items: Array<{ id: string; type: string; summary: string; sessionId: string; createdAt: string }>;
          total: number;
        }>
      >('/api/ai-chat/memories', { params }),
    delete: (memoryId: string) => api.delete<ApiResponse<{ success: boolean }>>(`/api/ai-chat/memories/${memoryId}`),
    deleteMany: (ids: string[]) =>
      api.post<ApiResponse<{ deleted: number }>>('/api/ai-chat/memories/batch-delete', { ids }),
    deleteAll: () => api.delete<ApiResponse<{ deleted: number }>>('/api/ai-chat/memories'),
  },
};
