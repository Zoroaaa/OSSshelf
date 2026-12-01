/**
 * lint 门禁的纯逻辑（无 I/O，便于测试）。
 *
 * 门禁口径（2026-12 调整）：
 *   1. 任何 error 一律失败（error 不允许被基线冻结）；
 *   2. 基线只用于记录「历史文件清单」，不再逐规则比对 warning 数量：
 *      no-non-null-assertion / no-explicit-any 已降为 warn，存量文件正常改动
 *      不应因为多一条断言或 any 就阻断发布；
 *   3. 新文件（不在基线里的文件）必须零问题，防止新增代码继续背债。
 *
 * 因此基线 = 「文件 × 规则」的历史快照，仅文件路径参与门禁，数量只用于
 * 报告存量变化（增加不阻断，减少时提示收紧）。
 */

export function summarize(eslintResults, root) {
  const counts = {};
  const errors = [];
  const files = new Set();
  for (const file of eslintResults) {
    const rel = file.filePath.startsWith(root) ? file.filePath.slice(root.length).replace(/^[\\/]/, '') : file.filePath;
    const relPosix = rel.split('\\').join('/');
    files.add(relPosix);
    for (const m of file.messages) {
      const rule = m.ruleId ?? (m.fatal ? 'parse-error' : 'unused-disable-directive');
      if (m.severity === 2) errors.push({ file: relPosix, line: m.line, rule, message: m.message });
      const key = `${relPosix}::${rule}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return { counts, errors, files };
}

export function compare(current, baseline) {
  const regressions = [];
  const improvements = [];
  for (const [key, n] of Object.entries(current)) {
    const allowed = baseline[key] ?? 0;
    if (n > allowed) regressions.push({ key, allowed, actual: n });
  }
  for (const [key, allowed] of Object.entries(baseline)) {
    const n = current[key] ?? 0;
    if (n < allowed) improvements.push({ key, allowed, actual: n });
  }
  return { regressions, improvements };
}

/** 旧格式（纯 counts）兼容：从 `path::rule` 的 key 还原文件路径集合 */
export function baselineFiles(baseline) {
  const files = new Set();
  for (const key of Object.keys(baseline)) files.add(key.slice(0, key.lastIndexOf('::')));
  return files;
}

/** 基线未登记过的文件里出现任何问题（warning 或 error）都算违规 */
export function findNewFileIssues(counts, knownFiles) {
  return Object.entries(counts)
    .filter(([key]) => !knownFiles.has(key.slice(0, key.lastIndexOf('::'))))
    .map(([key, actual]) => ({ key, actual }));
}

export function sortedObject(obj) {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
