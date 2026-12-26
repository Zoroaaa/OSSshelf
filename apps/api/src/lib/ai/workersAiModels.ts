/**
 * workersAiModels.ts — Workers AI 内置兜底模型清单
 *
 * 真实模型清单来自 @socle/catalog（与 Socle 目录共用一份）；
 * 这里仅前置 OSSshelf 自有的 `__custom__` 占位项（允许用户输入任意 @cf/ 模型 ID）。
 */
import {
  WORKERS_AI_FALLBACK_MODELS as SOCLE_WORKERS_AI_FALLBACK_MODELS,
  type WorkersAiFallbackModel,
} from '@socle/catalog';

export type { WorkersAiFallbackModel };

export const WORKERS_AI_FALLBACK_MODELS: WorkersAiFallbackModel[] = [
  {
    id: '__custom__',
    name: '自定义模型 (输入任意 @cf/ 模型 ID)',
    capabilities: ['chat', 'vision'],
    description:
      '手动输入任意 Cloudflare Workers AI 模型 ID，如 @cf/deepseek/deepseek-r1、@cf/black-forest-labs/flux-2-klein-4b 等。支持所有 Workers AI 目录中的模型。',
  },
  ...SOCLE_WORKERS_AI_FALLBACK_MODELS,
];
