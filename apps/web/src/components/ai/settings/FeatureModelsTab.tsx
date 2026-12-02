/**
 * FeatureModelsTab.tsx
 * 功能模型配置独立标签页：摘要 / 图片描述 / 图片标签 / OCR / 智能重命名。
 *
 * 可选项来自三处：已添加模型、Workers AI 实时目录、全局回退模型（仅管理员可见）。
 * 留空表示使用默认模型；OCR 默认回退到图片描述模型，再回退默认视觉模型。
 */

import { AlertCircle, FileText, Image as ImageIcon, Loader2, ScanText, Settings2, Tags, Type } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import type { AiModel } from '@/services/api';

interface FeatureModelConfigState {
  summary: string | null;
  imageCaption: string | null;
  imageTag: string | null;
  rename: string | null;
  ocr: string | null;
}

interface FeatureModelOption {
  value: string;
  label: string;
}

interface FeatureModelOptionGroup {
  label: string;
  options: FeatureModelOption[];
}

type FeatureKey = keyof FeatureModelConfigState;

interface FeatureModelsTabProps {
  isAIAvailable: boolean;
  onSwitchToModels: () => void;
  featureConfig: FeatureModelConfigState | null;
  models: AiModel[];
  providersData?: {
    workersAiModels: Array<{ id: string; name: string; capabilities: string[] }>;
  };
  configLoading: boolean;
  isSavingConfig: boolean;
  onFeatureConfigChange: (feature: FeatureKey, value: string) => void;
  /** 全局回退模型 ID；管理员可见，作为额外可选来源 */
  fallbackModelIds?: string[];
}

const FEATURE_ITEMS: Array<{
  key: FeatureKey;
  label: string;
  icon: React.ReactNode;
  desc: string;
  capability: 'chat' | 'vision';
  defaultHint: string;
}> = [
  {
    key: 'summary',
    label: '文件摘要',
    icon: <FileText className="h-4 w-4" />,
    desc: '生成文件内容摘要',
    capability: 'chat',
    defaultHint: '留空使用默认对话模型；支持 PDF 输入的模型会直接读取 PDF，否则使用抽取文本',
  },
  {
    key: 'rename',
    label: '智能重命名',
    icon: <Type className="h-4 w-4" />,
    desc: '智能建议文件名',
    capability: 'chat',
    defaultHint: '留空使用默认对话模型或当前激活模型',
  },
  {
    key: 'imageCaption',
    label: '图片描述',
    icon: <ImageIcon className="h-4 w-4" />,
    desc: '生成图片文字描述',
    capability: 'vision',
    defaultHint: '留空使用默认视觉模型',
  },
  {
    key: 'imageTag',
    label: '图片标签',
    icon: <Tags className="h-4 w-4" />,
    desc: '识别图片内容标签',
    capability: 'vision',
    defaultHint: '留空时优先复用图片描述模型',
  },
  {
    key: 'ocr',
    label: '图片 OCR',
    icon: <ScanText className="h-4 w-4" />,
    desc: '提取图片中的文字',
    capability: 'vision',
    defaultHint: '留空时依次使用图片描述模型、默认视觉模型（默认 @cf/meta/llama-4-scout-17b-16e-instruct）',
  },
];

const MODALITY_LABELS: Record<string, string> = {
  text: '文本',
  image: '图像',
  audio: '音频',
  video: '视频',
  pdf: 'PDF',
};

function modalitySuffix(model: AiModel): string {
  const labels = (model.inputModalities ?? [])
    .map((item) => MODALITY_LABELS[item])
    .filter((item): item is string => Boolean(item));
  return labels.length > 0 ? ` · ${labels.join('/')}` : '';
}

function supportsCapability(
  model: { capabilities: string[]; inputModalities?: string[] },
  capability: 'chat' | 'vision'
): boolean {
  if (capability === 'vision') {
    return model.capabilities.includes('vision') || (model.inputModalities ?? []).includes('image');
  }
  return model.capabilities.includes('chat') || model.capabilities.includes('completion');
}

function buildOptionGroups(
  capability: 'chat' | 'vision',
  models: AiModel[],
  workersAiModels: Array<{ id: string; name: string; capabilities: string[] }>,
  fallbackModelIds: string[],
  currentValue: string | null
): FeatureModelOptionGroup[] {
  const groups: FeatureModelOptionGroup[] = [];

  const configured = models
    .filter(
      (model) =>
        supportsCapability(model, capability) ||
        // 已添加模型的 capabilities 可能是旧数据，用同 modelId 的实时目录能力兜底
        workersAiModels.some((worker) => worker.id === model.modelId && supportsCapability(worker, capability))
    )
    .map((model) => ({
      value: model.id,
      label: `${model.name}${model.isActive ? ' ✓' : ''} · ${model.modelId}${modalitySuffix(model)}`,
    }));
  if (configured.length > 0) groups.push({ label: '已添加的模型', options: configured });

  // 已落库的模型以行 ID 为准；目录里同 modelId 的模型不再重复展示
  const configuredModelIds = new Set(models.map((model) => model.modelId));
  const workers = workersAiModels
    .filter((model) => !configuredModelIds.has(model.id) && supportsCapability(model, capability))
    .map((model) => ({ value: model.id, label: `Workers AI · ${model.name}` }));
  if (workers.length > 0) groups.push({ label: 'Workers AI 目录', options: workers });

  const knownValues = new Set([...configured, ...workers].map((option) => option.value));
  const fallback = fallbackModelIds
    .filter((id) => !knownValues.has(id) && !configuredModelIds.has(id))
    .map((id) => ({ value: id, label: `全局回退 · ${id}` }));
  if (fallback.length > 0) groups.push({ label: '全局回退模型', options: fallback });

  if (currentValue && !groups.some((group) => group.options.some((option) => option.value === currentValue))) {
    groups.unshift({ label: '当前配置', options: [{ value: currentValue, label: `${currentValue}（当前）` }] });
  }

  return groups;
}

export function FeatureModelsTab({
  isAIAvailable,
  onSwitchToModels,
  featureConfig,
  models,
  providersData,
  configLoading,
  isSavingConfig,
  onFeatureConfigChange,
  fallbackModelIds = [],
}: FeatureModelsTabProps) {
  if (!isAIAvailable) {
    return (
      <div className="border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 rounded-lg p-4">
        <div className="flex items-start gap-2">
          <AlertCircle className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-amber-800 dark:text-amber-200">AI 功能未配置</p>
            <p className="text-sm text-amber-700 dark:text-amber-300 mt-1">
              请先在「模型」标签页添加并激活一个 AI 模型，或配置 Workers AI 绑定。
            </p>
            <Button variant="outline" size="sm" className="mt-2" onClick={onSwitchToModels}>
              前往配置模型
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const workersAiModels = providersData?.workersAiModels ?? [];

  return (
    <div className="space-y-4">
      <section className="border rounded-lg p-4 sm:p-6">
        <div className="flex items-center gap-2 mb-1">
          <Settings2 className="h-5 w-5 text-purple-500" />
          <h2 className="text-lg sm:text-xl font-semibold">功能模型配置</h2>
          {isSavingConfig && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </div>
        <p className="text-sm text-muted-foreground mb-4">
          为不同 AI 功能选择专用模型；留空使用默认模型。OCR 可单独指定视觉模型。
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {FEATURE_ITEMS.map((item) => {
            const currentValue = featureConfig?.[item.key] ?? null;
            const groups = buildOptionGroups(
              item.capability,
              models,
              workersAiModels,
              fallbackModelIds,
              currentValue
            );

            return (
              <div key={item.key} className="border rounded-lg p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-primary">{item.icon}</span>
                  <span className="font-medium text-sm">{item.label}</span>
                  {item.capability === 'vision' && (
                    <span className="px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 text-[10px]">
                      vision
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">{item.desc}</p>
                <select
                  value={currentValue ?? '__default__'}
                  onChange={(event) => onFeatureConfigChange(item.key, event.target.value)}
                  disabled={configLoading}
                  className="w-full px-2 py-1.5 border rounded bg-background text-sm"
                >
                  <option value="__default__">使用默认模型</option>
                  {groups.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.options.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <p className="text-[11px] text-muted-foreground leading-relaxed">{item.defaultHint}</p>
              </div>
            );
          })}
        </div>

        <div className="mt-4 p-3 bg-muted/50 rounded-lg text-xs text-muted-foreground space-y-1">
          <p>图片描述、图片标签、OCR 均需要支持 vision 的模型；OCR 留空时优先复用图片描述模型。</p>
          <p>功能模型只对当前账号生效；全局回退模型由管理员在「系统配置 → 全局回退模型」中维护。</p>
        </div>
      </section>
    </div>
  );
}
