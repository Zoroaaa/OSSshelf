/**
 * modelRankings.ts
 * 外部免费榜单：D1 运行时快照 + 内置兜底，运行时只读匹配。
 *
 * 约束：
 * - 榜单由管理员在设置页导入（JSON 文件/粘贴/URL），写入 ai_catalog_snapshot 的独立行；
 *   运行时不主动抓取，避免外部站点不可用拖垮模型页。
 * - 匹配必须保守：先精确匹配归一化 modelKey，再用展示名；不做模糊包含匹配，
 *   避免把 "gpt-4o" 错配到 "gpt-4o-mini"。
 * - 表不存在或数据为空时回退内置快照（默认空），不影响模型管理。
 */

import { eq } from 'drizzle-orm';
import { getDb, aiCatalogSnapshot } from '../../../db';
import { AppError, throwAppError } from '../../../middleware/error';
import type { Env } from '../../../types/env';
import { AI_RANKING_DEFAULTS, getAiConfigBoolean, getAiConfigString } from '../aiConfigService';
import {
  MODEL_RANKINGS_SNAPSHOT,
  type ModelRankingEntry,
  type ModelRankingSnapshot,
} from './modelRankings.generated';

export type { ModelRankingEntry, ModelRankingSnapshot };

const SNAPSHOT_ID = 'model_rankings';
const CACHE_TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 5_000;
const FETCH_TIMEOUT_MS = 30_000;
const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;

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

// ── 导入解析 ───────────────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function extractRankingList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  const record = asRecord(raw);
  if (!record) return [];
  for (const key of ['entries', 'models', 'data']) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return [];
}

/**
 * 把任意公开榜单 JSON 归一化：支持 model/model_key/modelKey、score/elo/rating、
 * display_name/displayName、rank、votes；按分数降序并重排 rank，重复 modelKey 保留最高分。
 */
export function normalizeRankingEntries(raw: unknown): ModelRankingEntry[] {
  const list = extractRankingList(raw);
  const byKey = new Map<string, ModelRankingEntry>();

  for (const item of list) {
    const record = asRecord(item);
    if (!record) continue;

    const rawModel = record.modelKey ?? record.model_key ?? record.model ?? record.name ?? record.id;
    if (typeof rawModel !== 'string' || !rawModel.trim()) continue;

    const score = Number(record.score ?? record.elo ?? record.rating ?? record.value);
    if (!Number.isFinite(score)) continue;

    const modelKey = normalizeModelKey(rawModel);
    if (!modelKey) continue;

    const rawDisplay = record.displayName ?? record.display_name ?? record.name;
    const displayName =
      typeof rawDisplay === 'string' && rawDisplay.trim() && normalizeModelKey(rawDisplay) !== modelKey
        ? rawDisplay.trim()
        : undefined;

    const votes = Number(record.votes);
    const entry: ModelRankingEntry = {
      modelKey,
      ...(displayName ? { displayName } : {}),
      score,
      ...(Number.isFinite(votes) ? { votes } : {}),
    };

    const existing = byKey.get(modelKey);
    if (!existing || entry.score > existing.score) byKey.set(modelKey, entry);
  }

  return Array.from(byKey.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ENTRIES)
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}

// ── 运行时快照 ─────────────────────────────────────────────────────────────

export interface ModelRankingStatus {
  enabled: boolean;
  origin: 'runtime' | 'bundled';
  source: string;
  asOf: string | null;
  fetchedAt: string | null;
  entryCount: number;
}

interface RankingSnapshotState {
  snapshot: ModelRankingSnapshot;
  origin: 'runtime' | 'bundled';
  fetchedAt: string | null;
}

let cachedState: (RankingSnapshotState & { cachedAt: number }) | null = null;

function bundledState(): RankingSnapshotState {
  return { snapshot: MODEL_RANKINGS_SNAPSHOT, origin: 'bundled', fetchedAt: null };
}

async function readRankingState(env: Env): Promise<RankingSnapshotState> {
  const now = Date.now();
  if (cachedState && now - cachedState.cachedAt < CACHE_TTL_MS) return cachedState;

  try {
    const db = getDb(env.DB);
    const row = await db
      .select({
        payload: aiCatalogSnapshot.payload,
        fetchedAt: aiCatalogSnapshot.fetchedAt,
      })
      .from(aiCatalogSnapshot)
      .where(eq(aiCatalogSnapshot.id, SNAPSHOT_ID))
      .get();

    if (!row?.payload) {
      const state = bundledState();
      cachedState = { ...state, cachedAt: now };
      return state;
    }

    const parsed = asRecord(JSON.parse(row.payload));
    const entries = normalizeRankingEntries(parsed?.entries ?? []);
    if (entries.length === 0) {
      const state = bundledState();
      cachedState = { ...state, cachedAt: now };
      return state;
    }

    const state: RankingSnapshotState = {
      snapshot: {
        source: typeof parsed?.source === 'string' ? parsed.source : MODEL_RANKINGS_SNAPSHOT.source,
        asOf: typeof parsed?.asOf === 'string' ? parsed.asOf : null,
        entries,
      },
      origin: 'runtime',
      fetchedAt: row.fetchedAt,
    };
    cachedState = { ...state, cachedAt: now };
    return state;
  } catch {
    // 迁移未执行或表不存在时回退内置快照
    const state = bundledState();
    cachedState = { ...state, cachedAt: now };
    return state;
  }
}

async function saveRankingSnapshot(env: Env, snapshot: ModelRankingSnapshot): Promise<void> {
  const fetchedAt = new Date().toISOString();
  const db = getDb(env.DB);

  await db
    .insert(aiCatalogSnapshot)
    .values({
      id: SNAPSHOT_ID,
      payload: JSON.stringify(snapshot),
      generatedAt: snapshot.asOf,
      fetchedAt,
      // 复用目录表的计数字段：providerCount/modelCount 都记录榜单条目数
      providerCount: snapshot.entries.length,
      modelCount: snapshot.entries.length,
      source: snapshot.source,
    })
    .onConflictDoUpdate({
      target: aiCatalogSnapshot.id,
      set: {
        payload: JSON.stringify(snapshot),
        generatedAt: snapshot.asOf,
        fetchedAt,
        providerCount: snapshot.entries.length,
        modelCount: snapshot.entries.length,
        source: snapshot.source,
      },
    });

  cachedState = {
    snapshot,
    origin: 'runtime',
    fetchedAt,
    cachedAt: Date.now(),
  };
}

export async function getModelRankingStatus(env: Env): Promise<ModelRankingStatus> {
  const [enabled, state] = await Promise.all([
    getAiConfigBoolean(env, 'ai.ranking.enabled', AI_RANKING_DEFAULTS.enabled),
    readRankingState(env),
  ]);

  return {
    enabled,
    origin: state.origin,
    source: state.snapshot.source,
    asOf: state.snapshot.asOf,
    fetchedAt: state.fetchedAt,
    entryCount: state.snapshot.entries.length,
  };
}

export async function importModelRankingSnapshot(
  env: Env,
  input: { payload: unknown; source?: string; asOf?: string }
): Promise<ModelRankingStatus> {
  const record = asRecord(input.payload);
  const entries = normalizeRankingEntries(input.payload);
  if (entries.length === 0) {
    throwAppError('VALIDATION_ERROR', '榜单数据为空或格式无法识别');
  }

  const configSource = await getAiConfigString(env, 'ai.ranking.source', AI_RANKING_DEFAULTS.source);
  const source =
    input.source?.trim() ||
    (typeof record?.source === 'string' ? record.source.trim() : '') ||
    configSource ||
    AI_RANKING_DEFAULTS.source;
  const asOf =
    input.asOf?.trim() ||
    (typeof record?.asOf === 'string' ? record.asOf.trim() : '') ||
    new Date().toISOString().slice(0, 10);

  await saveRankingSnapshot(env, { source, asOf, entries });
  return getModelRankingStatus(env);
}

export async function syncModelRankingSnapshotFromUrl(
  env: Env,
  input: { url: string; source?: string; asOf?: string }
): Promise<ModelRankingStatus> {
  let target: URL;
  try {
    target = new URL(input.url);
  } catch {
    throwAppError('VALIDATION_ERROR', '榜单 URL 格式不正确');
  }
  if (target.protocol !== 'https:') {
    throwAppError('VALIDATION_ERROR', '榜单 URL 必须使用 https');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(target.toString(), {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });

    if (!response.ok) {
      throwAppError('AI_UPSTREAM_ERROR', `榜单地址返回 HTTP ${response.status}`);
    }

    const contentLength = Number(response.headers.get('content-length') ?? 0);
    if (contentLength > MAX_PAYLOAD_BYTES) {
      throwAppError('VALIDATION_ERROR', '榜单文件过大（超过 5MB）');
    }

    const text = await response.text();
    if (text.length > MAX_PAYLOAD_BYTES) {
      throwAppError('VALIDATION_ERROR', '榜单文件过大（超过 5MB）');
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throwAppError('VALIDATION_ERROR', '榜单地址返回的不是合法 JSON');
    }

    return await importModelRankingSnapshot(env, { payload, source: input.source, asOf: input.asOf });
  } catch (error) {
    if (error instanceof AppError) throw error;
    if ((error as Error)?.name === 'AbortError') {
      throwAppError('AI_TIMEOUT', '拉取榜单超时，请检查 URL 或稍后重试');
    }
    throwAppError('AI_UPSTREAM_ERROR', `拉取榜单失败：${(error as Error)?.message ?? '未知错误'}`);
  } finally {
    clearTimeout(timeout);
  }
}

export async function resetModelRankingSnapshot(env: Env): Promise<ModelRankingStatus> {
  const db = getDb(env.DB);
  await db.delete(aiCatalogSnapshot).where(eq(aiCatalogSnapshot.id, SNAPSHOT_ID));
  cachedState = null;
  return getModelRankingStatus(env);
}

export interface ModelRankingsView {
  enabled: boolean;
  origin: 'runtime' | 'bundled';
  source: string;
  asOf: string | null;
  fetchedAt: string | null;
  entries: ModelRankingEntry[];
}

export async function loadModelRankings(env: Env): Promise<ModelRankingsView> {
  const [enabled, state] = await Promise.all([
    getAiConfigBoolean(env, 'ai.ranking.enabled', AI_RANKING_DEFAULTS.enabled),
    readRankingState(env),
  ]);

  return {
    enabled,
    origin: state.origin,
    source: state.snapshot.source,
    asOf: state.snapshot.asOf,
    fetchedAt: state.fetchedAt,
    entries: enabled ? state.snapshot.entries : [],
  };
}
