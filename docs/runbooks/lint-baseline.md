# lint 门禁与基线

- 本地：`pnpm lint`。CI：deploy-api 工作流中的 `Lint gate` 步骤。
- 硬失败只有两类：
  1. **error 级问题**（任何文件）；
  2. **基线未登记的新文件出现任何问题**（error 或 warning）。
- 存量文件的 warning 只提示、不阻断。`no-non-null-assertion` 与 `no-explicit-any` 仍是 warning，正常改动多一条不会挂 CI。
- `lint-baseline.json` 结构为 `{ files, counts }`：`files` 登记全部已扫描文件（含零问题文件），`counts` 记录「文件 × 规则」的存量 warning 数量，仅用于提示与清理进度。
- 新增文件必须零问题。清理存量后运行 `pnpm lint:baseline:update` 收紧计数；提交 diff 中计数应只减不增。
- 原始 ESLint 输出：`pnpm lint:raw`；自动修复：`pnpm lint:fix`。
- 配置：根目录 `eslint.config.mjs`（ESLint 9 flat + typescript-eslint 8，不含 eslint-plugin-prettier；格式用 `pnpm format:check`）。
- 范围：仅 `.ts/.tsx`（vendored 的 js/mjs 不检查）。
- 工具自测：`pnpm test:scripts`（`scripts/lint-baseline.test.mjs`）。
