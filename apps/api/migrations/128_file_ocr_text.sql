-- 128_file_ocr_text.sql
-- N-5：OCR 与音视频转写结果落库，参与 buildFileTextForVector 的检索文本拼装。

ALTER TABLE files ADD COLUMN ocr_text TEXT;
ALTER TABLE files ADD COLUMN transcript_text TEXT;
