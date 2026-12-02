/**
 * probeService.ts
 * 模型批量可用性/延迟探测（不做质量评分）。
 *
 * 设计：
 * - 一次 run 覆盖多个已保存模型；每个模型一条队列消息，结果逐条落 ai_model_probe_results；
 * - 文本模型用流式首包测 TTFT；视觉模型只测总延迟（图片请求非流式）；
 * - 所有探测仍走 quota（管理员豁免），失败记录错误码，不中断整个 run。
 */

import { and, eq, sql } from 'drizzle-orm';
import { streamText } from 'ai';
import type { Env, AiTaskMessage } from '../../types/env';
import { getDb, aiModelProbeResults, aiModelProbeRuns } from '../../db';
import { logger } from '@osshelf/shared';
import { AI_PROBE_DEFAULTS, getAiConfigNumber } from './aiConfigService';
import { getAllModels, getModelById } from './modelService';
import { resolveModelRuntime } from './modelRuntime';
import { probeVisionModel } from './visionProbe';
import { recordUsage, reserveAiQuota } from './usage';
import { mapAiError } from './aiErrors';
import type { ModelConfig } from './types';

const PROBE_PROMPT = '这是一次连通性探测，请只回复 OK。';

export interface ProbeRunSummary {
  id: string;
  status: string;
  repeats: number;
  modelCount: number;
  completedCount: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface ProbeModelAggregate {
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

export interface ProbeRunDetail {
  run: ProbeRunSummary;
  models: ProbeModelAggregate[];
}

interface ProbeRow {
  modelRowId: string;
  modelKey: string;
  modelName: string;
  provider: string;
  ok: boolean;
  latencyMs: number | null;
  ttftMs: number | null;
  inputTokens: number;
  outputTokens: number;
  errorCode: string | null;
  errorMessage: string | null;
}

function percentile(values: number[], ratio: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index] ?? null;
}

/** 纯函数：把逐次结果聚合成模型级成功率与延迟分位，便于单测。 */
export function aggregateProbeResults(rows: ProbeRow[]): ProbeModelAggregate[] {
  const groups = new Map<string, ProbeRow[]>();
  for (const row of rows) {
    const list = groups.get(row.modelRowId) ?? [];
    list.push(row);
    groups.set(row.modelRowId, list);
  }

  return [...groups.entries()].map(([modelRowId, list]) => {
    const okRows = list.filter((row) => row.ok);
    const latencies = list.map((row) => row.latencyMs).filter((value): value is number => value !== null);
    const ttfts = list.map((row) => row.ttftMs).filter((value): value is number => value !== null);
    const failed = list.find((row) => !row.ok);
    const first = list[0];

    return {
      modelRowId,
      modelKey: first?.modelKey ?? '',
      modelName: first?.modelName ?? '',
      provider: first?.provider ?? '',
      total: list.length,
      okCount: okRows.length,
      successRate: list.length === 0 ? 0 : okRows.length / list.length,
      latencyP50: percentile(latencies, 0.5),
      latencyP95: percentile(latencies, 0.95),
      ttftP50: percentile(ttfts, 0.5),
      ttftP95: percentile(ttfts, 0.95),
      avgInputTokens:
        list.length === 0 ? 0 : Math.round(list.reduce((sum, row) => sum + row.inputTokens, 0) / list.length),
      avgOutputTokens:
        list.length === 0 ? 0 : Math.round(list.reduce((sum, row) => sum + row.outputTokens, 0) / list.length),
      lastError: failed ? `${failed.errorCode ?? 'ERROR'}: ${failed.errorMessage ?? '探测失败'}` : null,
    };
  });
}

function isVisionConfig(config: ModelConfig): boolean {
  const capabilities = Array.isArray(config.capabilities) ? config.capabilities : [];
  const modalities = Array.isArray(config.inputModalities) ? config.inputModalities : [];
  return capabilities.includes('vision') || modalities.includes('image');
}

interface SingleProbeResult {
  ok: boolean;
  latencyMs: number;
  ttftMs: number | null;
  inputTokens: number;
  outputTokens: number;
  errorCode: string | null;
  errorMessage: string | null;
}

async function probeTextModel(
  env: Env,
  userId: string,
  config: ModelConfig,
  timeoutMs: number
): Promise<SingleProbeResult> {
  const quota = await reserveAiQuota(env, userId, { estimatedTokens: 200, countRequest: false });
  if (!quota.allowed || !quota.reservation) {
    return {
      ok: false,
      latencyMs: 0,
      ttftMs: null,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: 'AI_QUOTA_EXCEEDED',
      errorMessage: '配额不足',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1_000, timeoutMs));
  const startedAt = Date.now();

  try {
    const { model } = await resolveModelRuntime(env, userId, config.id);
    const result = streamText({
      model,
      prompt: PROBE_PROMPT,
      temperature: 0,
      maxRetries: 0,
      abortSignal: controller.signal,
    });

    let ttftMs: number | null = null;
    for await (const chunk of result.textStream) {
      if (ttftMs === null && chunk.trim()) ttftMs = Date.now() - startedAt;
    }
    const latencyMs = Date.now() - startedAt;
    const usage = await result.usage;
    const inputTokens = usage?.inputTokens ?? 0;
    const outputTokens = usage?.outputTokens ?? 0;

    await quota.reservation.settle(inputTokens + outputTokens);
    await recordUsage(env, {
      userId,
      feature: 'test',
      provider: config.provider,
      modelId: config.modelId,
      inputTokens,
      outputTokens,
      latencyMs,
      status: 'completed',
    });

    return {
      ok: true,
      latencyMs,
      ttftMs: ttftMs ?? latencyMs,
      inputTokens,
      outputTokens,
      errorCode: null,
      errorMessage: null,
    };
  } catch (error) {
    await quota.reservation.release();
    const mapped = mapAiError(error);
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      ttftMs: null,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: mapped.code,
      errorMessage: mapped.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeVisionConfig(
  env: Env,
  userId: string,
  config: ModelConfig,
  _timeoutMs: number
): Promise<SingleProbeResult> {
  const quota = await reserveAiQuota(env, userId, { estimatedTokens: 400, countRequest: false });
  if (!quota.allowed || !quota.reservation) {
    return {
      ok: false,
      latencyMs: 0,
      ttftMs: null,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: 'AI_QUOTA_EXCEEDED',
      errorMessage: '配额不足',
    };
  }

  const startedAt = Date.now();
  try {
    const result = await probeVisionModel(env, userId, { config });
    const latencyMs = Date.now() - startedAt;
    const inputTokens = result.usage?.inputTokens ?? 0;
    const outputTokens = result.usage?.outputTokens ?? 0;
    await quota.reservation.settle(inputTokens + outputTokens);

    return {
      ok: result.ok,
      latencyMs,
      ttftMs: null,
      inputTokens,
      outputTokens,
      errorCode: result.ok ? null : 'VISION_PROBE_FAILED',
      errorMessage: result.ok ? null : `视觉探测未通过：${result.answer.slice(0, 200)}`,
    };
  } catch (error) {
    await quota.reservation.release();
    const mapped = mapAiError(error);
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      ttftMs: null,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: mapped.code,
      errorMessage: mapped.message,
    };
  }
}

async function insertProbeResult(
  env: Env,
  runId: string,
  config: ModelConfig,
  repeatIndex: number,
  result: SingleProbeResult
): Promise<void> {
  await getDb(env.DB)
    .insert(aiModelProbeResults)
    .values({
      id: crypto.randomUUID(),
      runId,
      modelRowId: config.id,
      modelKey: config.modelId,
      modelName: config.name,
      provider: config.provider,
      repeatIndex,
      ok: result.ok,
      latencyMs: result.latencyMs,
      ttftMs: result.ttftMs,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
      createdAt: new Date().toISOString(),
    });
}

export async function createProbeRun(
  env: Env,
  userId: string,
  modelIds: string[],
  repeatsOverride?: number
): Promise<ProbeRunSummary> {
  if (!env.AI_TASKS_QUEUE) throw new Error('AI_TASKS_QUEUE 未配置，无法批量测试');

  const [maxModels, defaultRepeats] = await Promise.all([
    getAiConfigNumber(env, 'ai.probe.max_models_per_run', AI_PROBE_DEFAULTS.maxModelsPerRun),
    getAiConfigNumber(env, 'ai.probe.repeats', AI_PROBE_DEFAULTS.repeats),
  ]);

  const models = await getAllModels(env, userId);
  const byId = new Map(models.map((model) => [model.id, model]));
  const selected = [...new Set(modelIds)].map((id) => byId.get(id)).filter((model): model is ModelConfig => Boolean(model));

  if (selected.length === 0) throw new Error('没有可测试的模型');
  if (selected.length > Math.max(1, maxModels)) {
    throw new Error(`单次最多测试 ${Math.max(1, maxModels)} 个模型`);
  }

  const repeats = Math.min(10, Math.max(1, Math.floor(repeatsOverride ?? defaultRepeats)));
  const runId = crypto.randomUUID();
  const now = new Date().toISOString();

  await getDb(env.DB).insert(aiModelProbeRuns).values({
    id: runId,
    userId,
    status: 'pending',
    repeats,
    modelCount: selected.length,
    completedCount: 0,
    createdAt: now,
    finishedAt: null,
  });

  for (const model of selected) {
    const message: AiTaskMessage = {
      type: 'model_probe',
      fileId: '',
      taskId: '',
      userId,
      runId,
      modelRowId: model.id,
    };
    await env.AI_TASKS_QUEUE.send(message);
  }

  return {
    id: runId,
    status: 'pending',
    repeats,
    modelCount: selected.length,
    completedCount: 0,
    createdAt: now,
    finishedAt: null,
  };
}

export async function executeModelProbeMessage(
  env: Env,
  message: AiTaskMessage
): Promise<{ success: boolean; error?: string }> {
  const runId = message.runId;
  const modelRowId = message.modelRowId;
  if (!runId || !modelRowId) return { success: false, error: '缺少 runId/modelRowId' };

  const db = getDb(env.DB);
  const run = await db.select().from(aiModelProbeRuns).where(eq(aiModelProbeRuns.id, runId)).get();
  if (!run) return { success: true };
  if (run.status === 'completed' || run.status === 'cancelled') return { success: true };

  await db.update(aiModelProbeRuns).set({ status: 'running' }).where(eq(aiModelProbeRuns.id, runId));

  const [timeoutMs, config] = await Promise.all([
    getAiConfigNumber(env, 'ai.probe.timeout_ms', AI_PROBE_DEFAULTS.timeoutMs),
    getModelById(env, message.userId, modelRowId),
  ]);

  if (!config) {
    for (let i = 0; i < run.repeats; i++) {
      await getDb(env.DB).insert(aiModelProbeResults).values({
        id: crypto.randomUUID(),
        runId,
        modelRowId,
        modelKey: modelRowId,
        modelName: '',
        provider: '',
        repeatIndex: i,
        ok: false,
        latencyMs: 0,
        ttftMs: null,
        inputTokens: 0,
        outputTokens: 0,
        errorCode: 'MODEL_NOT_FOUND',
        errorMessage: '模型不存在或已删除',
        createdAt: new Date().toISOString(),
      });
    }
  } else {
    for (let i = 0; i < run.repeats; i++) {
      const result = isVisionConfig(config)
        ? await probeVisionConfig(env, message.userId, config, timeoutMs)
        : await probeTextModel(env, message.userId, config, timeoutMs);
      await insertProbeResult(env, runId, config, i, result);
    }
  }

  await db
    .update(aiModelProbeRuns)
    .set({ completedCount: sql`${aiModelProbeRuns.completedCount} + 1` })
    .where(eq(aiModelProbeRuns.id, runId));

  const updated = await db.select().from(aiModelProbeRuns).where(eq(aiModelProbeRuns.id, runId)).get();
  if (updated && updated.completedCount >= updated.modelCount) {
    const failed = await db
      .select({ id: aiModelProbeResults.id })
      .from(aiModelProbeResults)
      .where(and(eq(aiModelProbeResults.runId, runId), eq(aiModelProbeResults.ok, false)))
      .limit(1);
    await db
      .update(aiModelProbeRuns)
      .set({ status: failed.length > 0 ? 'partial' : 'completed', finishedAt: new Date().toISOString() })
      .where(eq(aiModelProbeRuns.id, runId));
  }

  logger.info('AI_PROBE', 'Model probe finished', { runId, modelRowId, userId: message.userId });
  return { success: true };
}

export async function getProbeRun(env: Env, userId: string, runId: string): Promise<ProbeRunDetail | null> {
  const db = getDb(env.DB);
  const run = await db
    .select()
    .from(aiModelProbeRuns)
    .where(and(eq(aiModelProbeRuns.id, runId), eq(aiModelProbeRuns.userId, userId)))
    .get();
  if (!run) return null;

  const rows = await db
    .select()
    .from(aiModelProbeResults)
    .where(eq(aiModelProbeResults.runId, runId))
    .orderBy(aiModelProbeResults.repeatIndex);

  return {
    run: {
      id: run.id,
      status: run.status,
      repeats: run.repeats,
      modelCount: run.modelCount,
      completedCount: run.completedCount,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
    },
    models: aggregateProbeResults(
      rows.map((row) => ({
        modelRowId: row.modelRowId,
        modelKey: row.modelKey,
        modelName: row.modelName,
        provider: row.provider,
        ok: row.ok,
        latencyMs: row.latencyMs,
        ttftMs: row.ttftMs,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        errorCode: row.errorCode,
        errorMessage: row.errorMessage,
      }))
    ),
  };
}
