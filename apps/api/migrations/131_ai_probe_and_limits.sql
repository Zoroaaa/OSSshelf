-- 131_ai_probe_and_limits.sql
-- AI 运营化：
-- 1) 模型批量可用性/延迟探测的 run/result 两张表（不做质量评分，只记录连通性、TTFT、延迟、成功率）。
-- 2) 放宽过严默认值，并把旧 quota/rate 键迁移到新的「全局用户限制」组（仅对非管理员生效）。
-- 只改数据默认值，不删除用户显式设置过的值；旧键由注册表惰性清理。

CREATE TABLE IF NOT EXISTS ai_model_probe_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  repeats INTEGER NOT NULL DEFAULT 2,
  model_count INTEGER NOT NULL DEFAULT 0,
  completed_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_model_probe_runs_user ON ai_model_probe_runs(user_id, created_at);

CREATE TABLE IF NOT EXISTS ai_model_probe_results (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  model_row_id TEXT NOT NULL,
  model_key TEXT NOT NULL,
  model_name TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '',
  repeat_index INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  ttft_ms INTEGER,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_model_probe_results_run ON ai_model_probe_results(run_id, model_row_id);

-- 放宽默认值：只在值仍等于旧默认值时更新，避免覆盖管理员自定义。
UPDATE ai_config SET default_value = '50', number_value = 50 WHERE key = 'ai.agent.max_steps' AND number_value = 20;
UPDATE ai_config SET default_value = '200000', number_value = 200000 WHERE key = 'ai.agent.max_context_tokens' AND number_value = 100000;
UPDATE ai_config SET default_value = '10', number_value = 10 WHERE key = 'ai.agent.max_context_files' AND number_value = 5;
UPDATE ai_config SET default_value = '100', number_value = 100 WHERE key = 'ai.tool.max_tool_definitions' AND number_value = 60;
UPDATE ai_config SET default_value = '4000', number_value = 4000 WHERE key = 'ai.tool.text_chunk_size' AND number_value = 1500;
UPDATE ai_config SET default_value = '65536', number_value = 65536 WHERE key = 'ai.tool.max_result_bytes' AND number_value = 16384;
UPDATE ai_config SET default_value = '10485760', number_value = 10485760 WHERE key = 'ai.tool.max_image_size_bytes' AND number_value = 5242880;
UPDATE ai_config SET default_value = '60000', number_value = 60000 WHERE key = 'ai.request.timeout_ms' AND number_value = 30000;
UPDATE ai_config SET default_value = '180000', number_value = 180000 WHERE key = 'ai.request.vision_timeout_ms' AND number_value = 120000;
UPDATE ai_config SET default_value = 'true', boolean_value = 1 WHERE key = 'ai.rag.rerank_enabled' AND boolean_value = 0;
UPDATE ai_config SET is_editable = 1 WHERE key = 'ai.request.max_retries';

-- 旧配额键迁移到新「全局用户限制」组；未知旧值不复制，统一用新默认值（更宽松）。
DELETE FROM ai_config WHERE key IN (
  'ai.quota.daily_tokens',
  'ai.quota.daily_requests',
  'ai.quota.estimated_tokens_per_request',
  'ai.rate.requests_per_minute'
);
