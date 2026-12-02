/**
 * modelRankings.ts
 * 外部免费榜单快照的读取与模型匹配。
 *
 * 约束：
 * - 快照是构建产物，运行时只读；没有数据时返回空列表，不影响模型管理。
 * - 匹配必须保守：先精确匹配归一化 modelKey，再用展示名；不做模糊包含匹配，
 *   避免把 "gpt-4o" 错配到 "gpt-4o-mini"。
 */

import type { Env } from '../../../types/env';
import { AI_RANKING_DEFAULTS, getAiConfigBoolean, getAiConfigString } from '../aiConfigService';
import {
  MODEL_RANKINGS_SNAPSHOT,
  type ModelRankingEntry,
  type ModelRankingSnapshot,
} from './modelRankings.generated';

export type { ModelRankingEntry, ModelRankingSnapshot };

const PROVIDER_PREFIXES = [
  'openai/',
  'anthropic/',
  'google/',
  'meta-llama/',
  'meta/',
  'mistralai/',
  'mistral/',
  'qwen/',
  'deepseek/',
  'x-ai/',
  'cohere/',
  'amazon/',
  'microsoft/',
];

/** 归一化：小写、去 provider 前缀、去常见日期后缀（-2024-08-06 / -20240806） */
export function normalizeModelKey(value: string): string {
  let key = value.trim().toLowerCase();
  for (const prefix of PROVIDER_PREFIXES) {
    if (key.startsWith(prefix)) {
      key = key.slice(prefix.length);
      break;
    }
  }
  key = key.replace(/[-_](\d{4})[-_](\d{2})[-_](\d{2})$/u, '').replace(/[-_](\d{8})$/u, '');
  return key;
}

export function findModelRanking(
  entries: ModelRankingEntry[],
  modelKey: string,
  displayName?: string
): ModelRankingEntry | null {
  if (entries.length === 0) return null;
  const normalized = normalizeModelKey(modelKey);
  const byKey = entries.find((entry) => entry.modelKey === normalized);
  if (byKey) return byKey;

  if (displayName) {
    const normalizedName = normalizeModelKey(displayName);
    const byName = entries.find(
      (entry) => entry.displayName && normalizeModelKey(entry.displayName) === normalizedName
    );
    if (byName) return byName;
  }
  return null;
}

export interface ModelRankingsView {
  enabled: boolean;
  source: string;
  asOf: string | null;
  entries: ModelRankingEntry[];
}

export async function loadModelRankings(env: Env): Promise<ModelRankingsView> {
  const [enabled, source] = await Promise.all([
    getAiConfigBoolean(env, 'ai.ranking.enabled', AI_RANKING_DEFAULTS.enabled),
    getAiConfigString(env, 'ai.ranking.source', AI_RANKING_DEFAULTS.source),
  ]);

  return {
    enabled,
    source: source || MODEL_RANKINGS_SNAPSHOT.source,
    asOf: MODEL_RANKINGS_SNAPSHOT.asOf,
    entries: enabled ? MODEL_RANKINGS_SNAPSHOT.entries : [],
  };
}
