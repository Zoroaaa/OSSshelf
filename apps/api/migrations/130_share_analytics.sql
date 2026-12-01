-- 130_share_analytics.sql
-- 分享访问统计：浏览计数 + 最近访问时间 + 明细日志（用于 7 日趋势与最近访问列表）。
-- 下载/上传次数已由 shares.download_count / upload_count 维护，这里只补浏览维度。

ALTER TABLE shares ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shares ADD COLUMN last_accessed_at TEXT;

CREATE TABLE IF NOT EXISTS share_access_logs (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_share_access_logs_share ON share_access_logs(share_id, created_at);
CREATE INDEX IF NOT EXISTS idx_share_access_logs_created ON share_access_logs(created_at);
