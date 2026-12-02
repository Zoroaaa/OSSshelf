/**
 * toolRetriever.ts
 * 语义工具召回：把工具名+描述做 embedding，按用户问题召回 Top-K。
 *
 * 约束：
 * - 只做「候选召回」，最终仍交给 toolAdapter 的关键词分组与排序决定下发集合；
 * - embedding 走 resolveEmbeddingProvider（不绑定用户、不计配额），失败时返回 null，
 *   调用方回退到原有正则/二元组选择，不能因为向量服务不可用而让 Agent 没有工具。
 * - 工具向量缓存在 KV，key 带 embedding 模型名；模型切换后自动失效。
 */

import type { Env } from '../../types/env';
import { logger } from '@osshelf/shared';
import { TOOL_DEFINITIONS } from './agentTools';
import { resolveEmbeddingProvider } from './modelRuntime';

const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const EMBED_BATCH_SIZE = 32;
const MAX_DOC_CHARS = 600;

interface ToolVector {
  name: string;
  vector: number[];
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** 纯函数：按余弦相似度取 Top-K，返回 name → 归一化分数 */
export function rankToolVectors(
  queryVector: number[],
  tools: ToolVector[],
  topK: number
): Map<string, number> {
  const scored = tools
    .map((tool) => ({ name: tool.name, score: cosineSimilarity(queryVector, tool.vector) }))
    .filter((item) => item.name && Number.isFinite(item.score))
    .sort((a, b) => b.score - a.score);

  const limit = Math.max(1, Math.floor(topK));
  return new Map(scored.slice(0, limit).map((item) => [item.name, item.score]));
}

async function buildToolVectors(env: Env, modelKey: string): Promise<ToolVector[] | null> {
  const provider = await resolveEmbeddingProvider(env);
  if (provider.modelKey !== modelKey) return null;

  const docs = TOOL_DEFINITIONS.map((definition) =>
    `${definition.function.name}\n${definition.function.description}`.slice(0, MAX_DOC_CHARS)
  );

  const vectors: number[][] = [];
  for (let i = 0; i < docs.length; i += EMBED_BATCH_SIZE) {
    const batch = docs.slice(i, i + EMBED_BATCH_SIZE);
    const embedded = await provider.embed(batch);
    vectors.push(...embedded);
  }

  if (vectors.length !== TOOL_DEFINITIONS.length) return null;
  return TOOL_DEFINITIONS.map((definition, index) => ({
    name: definition.function.name,
    vector: vectors[index] ?? [],
  }));
}

export async function loadToolSemanticRelevance(
  env: Env,
  query: string,
  topK: number
): Promise<Map<string, number> | null> {
  const trimmed = query.trim();
  if (!trimmed || !env.KV) return null;

  try {
    const provider = await resolveEmbeddingProvider(env);
    const cacheKey = `ai:tool-embeddings:v1:${provider.modelKey}`;

    let tools = await env.KV.get<ToolVector[]>(cacheKey, 'json');
    if (!Array.isArray(tools) || tools.length !== TOOL_DEFINITIONS.length) {
      tools = await buildToolVectors(env, provider.modelKey);
      if (!tools) return null;
      await env.KV.put(cacheKey, JSON.stringify(tools), { expirationTtl: CACHE_TTL_SECONDS });
    }

    const [queryVector] = await provider.embed([trimmed.slice(0, 2_000)]);
    if (!queryVector || queryVector.length === 0) return null;

    return rankToolVectors(queryVector, tools, topK);
  } catch (error) {
    logger.warn('AI_TOOL_RETRIEVER', 'Semantic tool retrieval failed, falling back to keyword selection', {
      error: String(error),
    });
    return null;
  }
}
