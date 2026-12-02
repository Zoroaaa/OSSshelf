-- 132_document_extract.sql
-- 文档正文抽取结果：PDF/DOCX/PPTX/XLSX 的纯文本，供摘要、标签、检索复用。
-- extract_version 记录抽取器版本/模型版本，便于模型升级后重跑，避免误把旧结果当新结果。

ALTER TABLE files ADD COLUMN document_text TEXT;
ALTER TABLE files ADD COLUMN extract_version TEXT;
