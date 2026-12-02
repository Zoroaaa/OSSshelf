/**
 * SystemConfigPanel.tsx
 * AI 系统配置：分组导航 + 搜索 + 行式表单项
 */

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Lock, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { cn } from '@/utils';
import type { AiModel, AiSystemConfigItem, AiWorkersAiCatalogModel } from '@/services/api';

interface SystemConfigPanelProps {
  systemConfigs: AiSystemConfigItem[];
  configLoading: boolean;
  models: AiModel[];
  visionModels: AiModel[];
  workersAiModels?: AiWorkersAiCatalogModel[];
  modelCapabilityMap: Record<string, 'chat' | 'vision' | 'embedding' | 'transcription' | 'rerank'>;
  onRefetch: () => void;
  onUpdate: (params: { key: string; value: unknown }) => void;
  onReset: (key: string) => void;
  isUpdatePending: boolean;
  isResetPending: boolean;
}

const CATEGORY_LABELS: Record<string, string> = {
  model: '全局回退模型',
  parameter: '模型参数',
  agent: 'Agent 配置',
  task: '任务编排',
  tool: '工具配置',
  feature: '功能开关',
  rag: 'RAG 配置',
  ingest: '上传解析',
  retry: '重试与超时',
  limit: '全局用户限制',
  probe: '批量测试',
  ranking: '模型榜单',
  extract: '文档抽取与多模态',
  ui: '前端交互',
  prompt: '提示词模板',
};

const CATEGORY_ORDER = [
  'model',
  'parameter',
  'agent',
  'task',
  'tool',
  'feature',
  'rag',
  'ingest',
  'retry',
  'limit',
  'probe',
  'ranking',
  'extract',
  'ui',
  'prompt',
];
const ADVANCED_CATEGORY = '__advanced__';

function getCurrentValue(config: AiSystemConfigItem): string {
  if (config.valueType === 'string') return config.stringValue ?? config.defaultValue ?? '';
  if (config.valueType === 'number') return String(config.numberValue ?? config.defaultValue ?? '');
  if (config.valueType === 'boolean') return String(config.booleanValue);
  return config.jsonValue ?? config.defaultValue ?? '';
}

function isModified(config: AiSystemConfigItem): boolean {
  return getCurrentValue(config) !== config.defaultValue;
}

type DefaultModelCapability = 'chat' | 'vision' | 'embedding' | 'transcription' | 'rerank';

function supportsDefaultCapability(model: AiModel, capability: DefaultModelCapability): boolean {
  if (capability === 'embedding') return model.capabilities.includes('embedding');
  if (capability === 'transcription') return model.capabilities.includes('speech_to_text');
  if (capability === 'rerank') return model.capabilities.includes('rerank');
  if (capability === 'vision') {
    return model.capabilities.includes('vision') || (model.inputModalities ?? []).includes('image');
  }
  return model.capabilities.includes('chat') || model.capabilities.includes('completion');
}

function workerSupportsDefault(model: AiWorkersAiCatalogModel, capability: DefaultModelCapability): boolean {
  if (capability === 'embedding') return model.capabilities.includes('embedding');
  if (capability === 'transcription') return model.capabilities.includes('speech_to_text');
  if (capability === 'rerank') return model.capabilities.includes('rerank');
  if (capability === 'vision') return model.capabilities.includes('vision');
  return model.capabilities.includes('chat');
}

function buildDefaultModelOptions(
  capability: DefaultModelCapability,
  models: AiModel[],
  visionModels: AiModel[],
  workersAiModels: AiWorkersAiCatalogModel[]
): Array<{ value: string; label: string }> {
  const byValue = new Map<string, { value: string; label: string }>();
  const configured = (capability === 'vision' ? visionModels : models).filter(
    (model) =>
      supportsDefaultCapability(model, capability) ||
      // 已添加模型的 capabilities 可能是旧数据，用实时目录同 modelId 的能力兜底
      workersAiModels.some((worker) => worker.id === model.modelId && workerSupportsDefault(worker, capability))
  );

  for (const model of configured) {
    byValue.set(model.modelId, { value: model.modelId, label: `${model.name} · ${model.modelId}` });
  }

  for (const model of workersAiModels) {
    if (!workerSupportsDefault(model, capability) || byValue.has(model.id)) continue;
    byValue.set(model.id, { value: model.id, label: `Workers AI · ${model.name}` });
  }

  return Array.from(byValue.values());
}

function parseFallbackModels(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string' && value.trim() !== '') : [];
  } catch {
    return [];
  }
}

export function SystemConfigPanel({
  systemConfigs,
  configLoading,
  models,
  visionModels,
  workersAiModels = [],
  modelCapabilityMap,
  onRefetch,
  onUpdate,
  onReset,
  isUpdatePending,
  isResetPending,
}: SystemConfigPanelProps) {
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('model');
  const [expandedAdvanced, setExpandedAdvanced] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const config of systemConfigs) next[config.key] = getCurrentValue(config);
    setDrafts(next);
  }, [systemConfigs]);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return systemConfigs;
    return systemConfigs.filter(
      (config) =>
        config.label.toLowerCase().includes(keyword) ||
        config.key.toLowerCase().includes(keyword) ||
        (config.description ?? '').toLowerCase().includes(keyword)
    );
  }, [systemConfigs, search]);

  const normalConfigs = filtered.filter((config) => !config.ui?.advanced && config.isEditable !== false);
  const advancedConfigs = filtered.filter((config) => config.ui?.advanced || config.isEditable === false);

  const categories = useMemo(() => {
    const present = new Set(normalConfigs.map((config) => config.category));
    return CATEGORY_ORDER.filter((category) => present.has(category));
  }, [normalConfigs]);

  const visibleCategory = search.trim()
    ? (categories[0] ?? ADVANCED_CATEGORY)
    : categories.includes(activeCategory)
      ? activeCategory
      : (categories[0] ?? ADVANCED_CATEGORY);

  const categoryConfigs = search.trim()
    ? normalConfigs
    : normalConfigs.filter((config) => config.category === visibleCategory);

  const commitValue = (config: AiSystemConfigItem) => {
    if (!config.isEditable) return;
    const draft = drafts[config.key] ?? '';
    const ui = config.ui;

    if (config.valueType === 'number') {
      const number = Number(draft);
      if (!Number.isFinite(number)) {
        setErrors((prev) => ({ ...prev, [config.key]: '请输入有效数字' }));
        return;
      }
      if (ui?.min !== undefined && number < ui.min) {
        setErrors((prev) => ({ ...prev, [config.key]: `不能小于 ${ui.min}` }));
        return;
      }
      if (ui?.max !== undefined && number > ui.max) {
        setErrors((prev) => ({ ...prev, [config.key]: `不能大于 ${ui.max}` }));
        return;
      }
      setErrors((prev) => {
        const next = { ...prev };
        delete next[config.key];
        return next;
      });
      onUpdate({ key: config.key, value: number });
      return;
    }

    if (config.valueType === 'string') {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[config.key];
        return next;
      });
      onUpdate({ key: config.key, value: draft });
      return;
    }

    // json 类型与其它类型共用通用文本输入框：失焦时尝试解析，成功才提交，失败给出格式提示
    if (config.valueType === 'json') {
      if (draft.trim() === '') {
        setErrors((prev) => ({ ...prev, [config.key]: '请输入有效 JSON' }));
        return;
      }
      try {
        const parsed = JSON.parse(draft);
        setErrors((prev) => {
          const next = { ...prev };
          delete next[config.key];
          return next;
        });
        onUpdate({ key: config.key, value: parsed });
      } catch {
        setErrors((prev) => ({ ...prev, [config.key]: 'JSON 格式无效，请检查后重试' }));
      }
    }
  };

  const renderControl = (config: AiSystemConfigItem) => {
    const ui = config.ui;
    const value = drafts[config.key] ?? getCurrentValue(config);
    const error = errors[config.key];

    if (!config.isEditable) {
      return (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock className="h-3.5 w-3.5" />
          <code className="px-2 py-1 bg-muted rounded font-mono">{getCurrentValue(config) || '(空)'}</code>
        </div>
      );
    }

    if (config.valueType === 'boolean') {
      return (
        <button
          type="button"
          onClick={() => onUpdate({ key: config.key, value: !config.booleanValue })}
          disabled={isUpdatePending}
          className={cn(
            'relative inline-flex h-5 w-9 items-center rounded-full transition-colors flex-shrink-0',
            config.booleanValue ? 'bg-primary' : 'bg-muted'
          )}
        >
          <span
            className={cn(
              'inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform',
              config.booleanValue ? 'translate-x-5' : 'translate-x-0.5'
            )}
          />
        </button>
      );
    }

    const modelCapability = modelCapabilityMap[config.key];
    if (modelCapability) {
      const options = buildDefaultModelOptions(modelCapability, models, visionModels, workersAiModels);
      const defaultLabel = config.defaultValue ? `${config.defaultValue}（默认）` : '留空（沿用当前会话模型）';
      return (
        <select
          value={value}
          onChange={(event) => onUpdate({ key: config.key, value: event.target.value })}
          disabled={isUpdatePending}
          className="w-full sm:w-72 px-2 py-1.5 text-xs border rounded-lg bg-background"
        >
          <option value={config.defaultValue}>{defaultLabel}</option>
          {value && value !== config.defaultValue && !options.some((option) => option.value === value) && (
            <option value={value}>{value}（当前）</option>
          )}
          {options
            .filter((option) => option.value !== config.defaultValue)
            .map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
        </select>
      );
    }

    // 全局回退模型：用有序列表替代原始 JSON 输入，值存 modelId 以便跨用户复用
    if (config.key === 'ai.model.fallback_models') {
      const current = parseFallbackModels(drafts[config.key] ?? getCurrentValue(config));
      const configuredOptions = models
        .filter((model, index, list) => list.findIndex((item) => item.modelId === model.modelId) === index)
        .map((model) => ({ value: model.modelId, label: `${model.name} · ${model.modelId}` }));
      const used = new Set(current);
      const workerOptions = workersAiModels
        .filter((model) => !used.has(model.id) && !models.some((item) => item.modelId === model.id))
        .map((model) => ({ value: model.id, label: `Workers AI · ${model.name}` }));

      const updateFallback = (next: string[]) => onUpdate({ key: config.key, value: next });
      const labelFor = (id: string) => {
        const configured = models.find((model) => model.id === id || model.modelId === id);
        if (configured) return `${configured.name} · ${configured.modelId}`;
        const worker = workersAiModels.find((model) => model.id === id);
        return worker ? `Workers AI · ${worker.name}` : id;
      };

      return (
        <div className="w-full sm:w-[28rem] space-y-2">
          {current.length === 0 ? (
            <p className="text-xs text-muted-foreground">未配置回退模型</p>
          ) : (
            <div className="space-y-1">
              {current.map((id, index) => (
                <div
                  key={`${id}-${index}`}
                  className="flex items-center gap-2 rounded-md border bg-background px-2 py-1.5"
                >
                  <span className="w-4 text-[11px] text-muted-foreground flex-shrink-0">{index + 1}</span>
                  <span className="flex-1 min-w-0 truncate text-xs" title={labelFor(id)}>
                    {labelFor(id)}
                  </span>
                  <button
                    type="button"
                    disabled={isUpdatePending || index === 0}
                    onClick={() => {
                      const next = [...current];
                      const previous = next[index - 1];
                      const currentItem = next[index];
                      if (previous === undefined || currentItem === undefined) return;
                      next[index - 1] = currentItem;
                      next[index] = previous;
                      updateFallback(next);
                    }}
                    className="text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-40"
                  >
                    上移
                  </button>
                  <button
                    type="button"
                    disabled={isUpdatePending || index === current.length - 1}
                    onClick={() => {
                      const next = [...current];
                      const currentItem = next[index];
                      const following = next[index + 1];
                      if (currentItem === undefined || following === undefined) return;
                      next[index] = following;
                      next[index + 1] = currentItem;
                      updateFallback(next);
                    }}
                    className="text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-40"
                  >
                    下移
                  </button>
                  <button
                    type="button"
                    disabled={isUpdatePending}
                    onClick={() => updateFallback(current.filter((_, itemIndex) => itemIndex !== index))}
                    className="text-[11px] text-red-500 hover:text-red-600 disabled:opacity-40"
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
          )}

          <select
            value=""
            onChange={(event) => {
              const next = event.target.value;
              if (!next || current.includes(next)) return;
              updateFallback([...current, next]);
            }}
            disabled={isUpdatePending}
            className="w-full px-2 py-1.5 text-xs border rounded-lg bg-background"
          >
            <option value="">添加回退模型…</option>
            {configuredOptions.length > 0 && (
              <optgroup label="已添加模型">
                {configuredOptions.map((option) => (
                  <option key={`cfg-${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </optgroup>
            )}
            {workerOptions.length > 0 && (
              <optgroup label="Workers AI 目录">
                {workerOptions.map((option) => (
                  <option key={`wa-${option.value}`} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <p className="text-[10px] text-muted-foreground">按顺序尝试，最多使用前 3 个；建议选择已添加模型或 Workers AI 模型。</p>
        </div>
      );
    }

    if (ui?.multiline) {
      return (
        <div className="w-full">
          <textarea
            value={value}
            onChange={(event) => setDrafts((prev) => ({ ...prev, [config.key]: event.target.value }))}
            onBlur={() => commitValue(config)}
            rows={ui.rows ?? 4}
            className="w-full px-3 py-2 text-xs border rounded-lg bg-background font-mono"
          />
          {error && <p className="text-[11px] text-red-500 mt-1">{error}</p>}
        </div>
      );
    }

    return (
      <div className="w-full sm:w-64">
        <div className="flex items-center gap-1.5">
          <input
            type={config.valueType === 'number' ? 'number' : 'text'}
            value={value}
            min={ui?.min}
            max={ui?.max}
            step={ui?.step}
            onChange={(event) => setDrafts((prev) => ({ ...prev, [config.key]: event.target.value }))}
            onBlur={() => commitValue(config)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitValue(config);
            }}
            className={cn(
              'flex-1 min-w-0 px-2.5 py-1.5 text-xs border rounded-lg bg-background font-mono',
              error && 'border-red-400'
            )}
          />
          {ui?.unit && <span className="text-[11px] text-muted-foreground flex-shrink-0">{ui.unit}</span>}
        </div>
        {error && <p className="text-[11px] text-red-500 mt-1">{error}</p>}
        {ui?.min !== undefined && ui?.max !== undefined && !error && (
          <p className="text-[10px] text-muted-foreground mt-0.5">
            范围 {ui.min} - {ui.max}
          </p>
        )}
      </div>
    );
  };

  const renderConfigRow = (config: AiSystemConfigItem) => (
    <div
      key={config.key}
      className={cn(
        'flex flex-col sm:flex-row sm:items-start gap-2 p-3 rounded-lg border bg-card',
        isModified(config) && 'border-primary/30 bg-primary/[0.02]'
      )}
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-sm font-medium">{config.label}</span>
          {isModified(config) && (
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-primary/10 text-primary">已修改</span>
          )}
          {!config.isEditable && (
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-muted text-muted-foreground">只读</span>
          )}
        </div>
        {config.description && (
          <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{config.description}</p>
        )}
        <p className="text-[10px] text-muted-foreground mt-0.5 font-mono">{config.key}</p>
      </div>
      <div className="flex items-start gap-1.5 sm:max-w-[50%]">
        {renderControl(config)}
        {isModified(config) && config.isEditable && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 flex-shrink-0"
            onClick={() => onReset(config.key)}
            disabled={isResetPending}
            title="重置为默认值"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );

  if (configLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <RefreshCw className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-lg sm:text-xl font-semibold">系统配置</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            以下配置对全部用户生效；功能级模型请在「功能模型」中设置。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border bg-background px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索配置项"
              className="w-40 sm:w-56 bg-transparent text-xs focus:outline-none"
            />
          </div>
          <Button variant="outline" size="sm" onClick={onRefetch} disabled={configLoading}>
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex flex-col lg:flex-row gap-4">
        <div className="lg:w-48 flex-shrink-0">
          <div className="flex lg:flex-col gap-1 overflow-x-auto no-scrollbar">
            {categories.map((category) => {
              const count = normalConfigs.filter((config) => config.category === category).length;
              return (
                <button
                  key={category}
                  onClick={() => setActiveCategory(category)}
                  className={cn(
                    'flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-sm whitespace-nowrap transition-colors',
                    visibleCategory === category
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                  )}
                >
                  <span>{CATEGORY_LABELS[category] || category}</span>
                  <span
                    className={cn(
                      'px-1.5 py-0.5 rounded text-[10px]',
                      visibleCategory === category ? 'bg-primary-foreground/20' : 'bg-muted'
                    )}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
            {advancedConfigs.length > 0 && (
              <button
                onClick={() => setExpandedAdvanced(!expandedAdvanced)}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-sm text-muted-foreground hover:bg-accent whitespace-nowrap"
              >
                <span className="flex items-center gap-1">
                  <Lock className="h-3.5 w-3.5" />
                  只读参数
                </span>
                {expandedAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 min-w-0 space-y-2">
          {search.trim() ? (
            filtered.length === 0 ? (
              <div className="text-center py-10 text-sm text-muted-foreground">没有匹配的配置项</div>
            ) : (
              <>
                {normalConfigs.map(renderConfigRow)}
                {advancedConfigs.map(renderConfigRow)}
              </>
            )
          ) : (
            <>
              {categoryConfigs.map(renderConfigRow)}
              {expandedAdvanced && (
                <div className="space-y-2 pt-2">
                  <p className="text-xs text-muted-foreground px-1">只读参数由系统维护，仅供排查。</p>
                  {advancedConfigs.map(renderConfigRow)}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
