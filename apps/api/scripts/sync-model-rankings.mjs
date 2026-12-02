#!/usr/bin/env node
/**
 * sync-model-rankings.mjs
 * 离线导入外部免费榜单快照（默认 LMArena），生成 modelRankings.generated.ts。
 *
 * 不在 Worker 运行时抓取，也不接付费 API。管理员手动导出/下载榜单 JSON 后执行：
 *   node apps/api/scripts/sync-model-rankings.mjs --input ./lmarena.json --source lmarena --as-of 2026-12-01
 *
 * 支持的输入形状（任选其一）：
 *   [{ "model": "gpt-4o", "score": 1300, "rank": 1, "votes": 12345 }]
 *   { "models": [...] } / { "entries": [...] } / { "data": [...] }
 */

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const inputPath = argValue('--input');
const source = argValue('--source') ?? 'lmarena';
const asOf = argValue('--as-of') ?? null;
const outputPath =
  argValue('--out') ??
  path.resolve(process.cwd(), 'apps/api/src/lib/ai/catalog/modelRankings.generated.ts');

if (!inputPath) {
  console.error('用法: node sync-model-rankings.mjs --input <榜单.json> [--source lmarena] [--as-of YYYY-MM-DD]');
  process.exit(1);
}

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

function normalizeModelKey(value) {
  let key = String(value ?? '').trim().toLowerCase();
  for (const prefix of PROVIDER_PREFIXES) {
    if (key.startsWith(prefix)) {
      key = key.slice(prefix.length);
      break;
    }
  }
  return key.replace(/[-_](\d{4})[-_](\d{2})[-_](\d{2})$/u, '').replace(/[-_](\d{8})$/u, '');
}

const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
const list = Array.isArray(raw) ? raw : (raw.models ?? raw.entries ?? raw.data ?? []);
if (!Array.isArray(list)) {
  console.error('输入不是数组，也未找到 models/entries/data 数组');
  process.exit(1);
}

const entries = list
  .map((item) => {
    const model = item.model ?? item.model_key ?? item.name ?? item.id;
    const score = Number(item.score ?? item.elo ?? item.rating ?? item.value);
    if (!model || !Number.isFinite(score)) return null;
    return {
      modelKey: normalizeModelKey(model),
      displayName: String(item.display_name ?? item.name ?? model),
      score,
      rank: Number.isFinite(Number(item.rank)) ? Number(item.rank) : undefined,
      votes: Number.isFinite(Number(item.votes)) ? Number(item.votes) : undefined,
    };
  })
  .filter(Boolean)
  .sort((a, b) => b.score - a.score);

entries.forEach((entry, index) => {
  if (!entry.rank) entry.rank = index + 1;
});

const content = `/**
 * modelRankings.generated.ts
 * 由 scripts/sync-model-rankings.mjs 生成，勿手工编辑。
 * source: ${source}
 * asOf: ${asOf ?? 'null'}
 */

export interface ModelRankingEntry {
  modelKey: string;
  displayName?: string;
  score: number;
  rank?: number;
  votes?: number;
}

export interface ModelRankingSnapshot {
  source: string;
  asOf: string | null;
  entries: ModelRankingEntry[];
}

export const MODEL_RANKINGS_SNAPSHOT: ModelRankingSnapshot = ${JSON.stringify(
  { source, asOf, entries },
  null,
  2
)};
`;

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, content, 'utf8');
console.log(`已写入 ${outputPath}：${entries.length} 条榜单记录`);
