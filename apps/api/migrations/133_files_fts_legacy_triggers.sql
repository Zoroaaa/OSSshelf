-- ═══════════════════════════════════════════════════════════════════════════
-- 133_files_fts_legacy_triggers.sql
-- 修复 070 旧 files_fts 触发器在 FTS5 external content 表上的写法错误
--
-- 背景：files_fts 是 content='files' 的外部内容表，触发器却直接 UPDATE/DELETE 索引行。
--       FTS5 对这类表要求用官方 'delete' 命令移除旧词条，否则在修改 name/description/
--       ai_summary 时抛 "database disk image is malformed"（Node 24 SQLite 可稳定复现），
--       并且可能让旧索引与 files 表内容不一致。
-- 方案：保留旧表与 INSERT 触发器，重建 UPDATE/DELETE 触发器为 'delete' + 重新插入；
--       旧表继续作为 search.ts 的熔断回退，不改查询路径。
-- ═══════════════════════════════════════════════════════════════════════════

DROP TRIGGER IF EXISTS files_fts_update;
DROP TRIGGER IF EXISTS files_fts_delete;

CREATE TRIGGER files_fts_update AFTER UPDATE ON files
BEGIN
  INSERT INTO files_fts(files_fts, rowid, id, name, description, ai_summary)
  VALUES('delete', OLD.rowid, OLD.id, OLD.name, OLD.description, OLD.ai_summary);
  INSERT INTO files_fts(rowid, id, name, description, ai_summary)
  VALUES (NEW.rowid, NEW.id, NEW.name, NEW.description, NEW.ai_summary);
END;

CREATE TRIGGER files_fts_delete AFTER DELETE ON files
BEGIN
  INSERT INTO files_fts(files_fts, rowid, id, name, description, ai_summary)
  VALUES('delete', OLD.rowid, OLD.id, OLD.name, OLD.description, OLD.ai_summary);
END;
