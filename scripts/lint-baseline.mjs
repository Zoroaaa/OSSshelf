#!/usr/bin/env node
/**
 * lint 门禁（基线冻结）
 *   node scripts/lint-baseline.mjs            检查：error 或新文件问题 → 退出码 1
 *   node scripts/lint-baseline.mjs --update   以当前结果重写基线（只应在“清理存量后收紧”时使用）
 *
 * 为什么不直接 --max-warnings 0：存量有数百条 warning（non-null 断言 / any），
 * 一次清完不现实。但逐规则冻结 warning 数量会让正常改动频繁撞线（多一个断言就红），
 * 因此门禁只硬拦两类：
 *   1. error 级问题（真正的 bug 风险，不参与基线冻结）；
 *   2. 基线未登记的新文件出现任何问题（新代码零容忍）。
 * 存量文件的 warning 数量只做提示，不再阻断发布。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarize, compare, baselineFiles, findNewFileIssues, sortedObject } from './lint-baseline-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = path.join(root, 'lint-baseline.json');
const update = process.argv.includes('--update');

const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'eslint.cmd' : 'eslint');
const r = spawnSync(bin, ['.', '-f', 'json'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: process.platform === 'win32' });
if (r.error || !r.stdout) {
  console.error('[lint] ESLint 运行失败：', r.error?.message ?? r.stderr);
  process.exit(2);
}
const { counts, errors, files } = summarize(JSON.parse(r.stdout), root);
const total = Object.values(counts).reduce((a, b) => a + b, 0);

if (errors.length > 0) {
  console.error(`[lint] 存在 ${errors.length} 个 error（error 不允许被基线冻结，必须修复）：`);
  for (const e of errors.slice(0, 50)) console.error(`  ${e.file}:${e.line}  ${e.rule}  ${e.message}`);
  if (errors.length > 50) console.error(`  … 另有 ${errors.length - 50} 个`);
  process.exit(1);
}

if (update) {
  // 同时记录全部已扫描文件：零问题的新文件也进入基线，后续正常改动不会被当成“新文件”
  const next = { files: [...files].sort(), counts: sortedObject(counts) };
  writeFileSync(baselinePath, JSON.stringify(next, null, 2) + '\n');
  console.log(
    `[lint] 基线已更新：${files.size} 个文件，${Object.keys(counts).length} 个 文件×规则 条目，共 ${total} 条 warning`
  );
  process.exit(0);
}

const rawBaseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : null;
// 兼容旧格式（纯 counts）；新格式为 { files, counts }
const baseline = rawBaseline?.counts ?? rawBaseline ?? {};
const knownFiles = new Set(rawBaseline?.files ?? [...baselineFiles(baseline)]);
const newFileIssues = findNewFileIssues(counts, knownFiles);

if (newFileIssues.length > 0) {
  console.error(`[lint] 发现 ${newFileIssues.length} 处新文件问题（新文件必须零问题）：`);
  for (const g of newFileIssues) console.error(`  ${g.key}  现在 ${g.actual}`);
  console.error('请修复，或确认该文件确属存量后运行 `pnpm lint:baseline:update`。');
  process.exit(1);
}

const { regressions, improvements } = compare(counts, baseline);
console.log(`[lint] 通过：0 error，新文件 0 问题；存量 warning 共 ${total} 条（不阻断）`);
if (regressions.length > 0) {
  const added = regressions.reduce((s, g) => s + (g.actual - g.allowed), 0);
  console.log(`[lint] 提示：存量文件新增 ${added} 条 warning，建议顺手清理，不阻断本次发布`);
}
if (improvements.length > 0) {
  const fewer = improvements.reduce((s, g) => s + (g.allowed - g.actual), 0);
  console.log(`[lint] 存量已减少 ${fewer} 条，建议运行 \`pnpm lint:baseline:update\` 收紧基线`);
}
