/**
 * socleEmbed.ts — 向量化经 Socle embed 执行器调用（ossshelf.embed 组件）
 *
 * 约束：
 * - 仍使用 Workers AI 绑定与 ai.default_model.embedding 配置；
 * - 配额预扣、成功/失败用量记账保持原口径（失败释放预扣，不记账成功用量）；
 * - 组件层只负责输入/输出 schema 校验与内核调用，业务分块仍在 vectorIndex。
 */
import { createKernel } from '@socle/core';
import { createWorkersAiEmbedDriver, type WorkersAiBinding } from '@socle/adapters';
import { createComponentRuntime } from '@socle/components';
import type { Env } from '../../types/env';
import { AiError } from './aiErrors';
import { OSSSHELF_COMPONENTS, OSSSHELF_COMPONENT_IDS } from './ossshelfComponents';
import { resolveSocleComponentManifest } from './socleManager';
import { recordUsage, reserveAiQuota } from './usage';
import { estimateTokens } from './utils';

export interface SocleEmbeddingProvider {
  modelKey: string;
  embed(texts: string[]): Promise<number[][]>;
}

export async function createSocleEmbeddingProvider(
  env: Env,
  modelKey: string,
  options: { userId?: string; feature?: string } = {}
): Promise<SocleEmbeddingProvider> {
  if (!env.AI) {
    throw new AiError('AI_CONFIG_INVALID', 'Workers AI 绑定未配置，无法生成向量');
  }

  const binding = { binding: () => env.AI as unknown as WorkersAiBinding | undefined };
  const kernel = createKernel({
    drivers: [createWorkersAiEmbedDriver(binding)],
    providers: [],
  });
  const runtime = createComponentRuntime({ kernel });
  const embedManifest = await resolveSocleComponentManifest(env, OSSSHELF_COMPONENTS.embed);
  runtime.register(embedManifest);

  return {
    modelKey,
    async embed(texts: string[]): Promise<number[][]> {
      if (texts.length === 0) return [];
      const userId = options.userId;
      const estimatedInput = texts.reduce((sum, text) => sum + estimateTokens(text), 0);

      let reservation: Awaited<ReturnType<typeof reserveAiQuota>>['reservation'];
      if (userId) {
        const quota = await reserveAiQuota(env, userId, {
          estimatedTokens: estimatedInput,
          countRequest: false,
        });
        if (!quota.allowed || !quota.reservation) {
          throw new AiError('AI_RATE_LIMIT', '今日 AI Token 配额已用完，请稍后再试');
        }
        reservation = quota.reservation;
      }

      const startedAt = Date.now();
      const result = await runtime.run(OSSSHELF_COMPONENT_IDS.embed, {
        input: { input: texts },
        layers: {
          host: {
            model: {
              targets: [{ kind: 'workers', model: modelKey }],
            },
          },
        },
      });

      if (!result.ok) {
        await reservation?.release();
        throw new AiError('AI_UPSTREAM_ERROR', result.error?.message ?? '生成向量失败');
      }

      const value = result.value as { embeddings?: unknown } | undefined;
      const embeddings = Array.isArray(value?.embeddings)
        ? (value.embeddings as number[][]).filter(
            (item): item is number[] => Array.isArray(item) && item.every(n => typeof n === 'number')
          )
        : [];
      if (embeddings.length !== texts.length) {
        await reservation?.release();
        throw new AiError('AI_UPSTREAM_ERROR', 'Failed to generate embeddings: empty data');
      }

      if (userId) {
        await recordUsage(env, {
          userId,
          feature: options.feature ?? 'embedding',
          provider: 'workers_ai',
          modelId: modelKey,
          inputTokens: estimatedInput,
          outputTokens: 0,
          latencyMs: Date.now() - startedAt,
          status: 'completed',
        });
      }
      await reservation?.settle(estimatedInput);
      return embeddings;
    },
  };
}
