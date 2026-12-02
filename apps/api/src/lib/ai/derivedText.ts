/**
 * derivedText.ts
 * 索引前的派生文本补齐：文档正文、图片 OCR、音视频转写。
 *
 * 只做一次（已有值直接跳过），失败只记日志，不阻断索引：
 * 索引失败会重试，派生文本失败不应让整个文件不可检索。
 */

import { eq } from 'drizzle-orm';
import type { Env } from '../../types/env';
import { getDb, files } from '../../db';
import { logger } from '@osshelf/shared';
import {
  AI_EXTRACT_DEFAULTS,
  getAiConfigBoolean,
  getAiConfigNumber,
  getAiConfigString,
} from './aiConfigService';
import { DOCUMENT_EXTRACT_VERSION, extractDocumentText, isDocumentFile } from './documentExtract';
import { describeDocumentImage, generateAudioTranscript, generateImageOcr } from './features';
import { fetchFileBuffer } from './utils';

export async function ensureDerivedText(env: Env, fileId: string, userId?: string): Promise<void> {
  const db = getDb(env.DB);
  const file = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!file) return;

  const [extractEnabled, ocrAuto, transcriptionAuto, transcriptionProvider, maxChars, maxExtractBytes] =
    await Promise.all([
      getAiConfigBoolean(env, 'ai.extract.enabled', AI_EXTRACT_DEFAULTS.enabled),
      getAiConfigBoolean(env, 'ai.ocr.auto_enabled', AI_EXTRACT_DEFAULTS.ocrAutoEnabled),
      getAiConfigBoolean(env, 'ai.transcription.auto_enabled', AI_EXTRACT_DEFAULTS.transcriptionAutoEnabled),
      getAiConfigString(env, 'ai.transcription.provider', AI_EXTRACT_DEFAULTS.transcriptionProvider),
      getAiConfigNumber(env, 'ai.extract.max_chars', AI_EXTRACT_DEFAULTS.maxChars),
      getAiConfigNumber(env, 'ai.extract.max_file_bytes', AI_EXTRACT_DEFAULTS.maxFileBytes),
    ]);

  // ── 文档正文 ──
  const needsDocumentExtract =
    isDocumentFile(file.mimeType, file.name) &&
    (!file.documentText || file.extractVersion !== DOCUMENT_EXTRACT_VERSION);
  if (extractEnabled && needsDocumentExtract) {
    if (file.size > maxExtractBytes) {
      logger.info('AI_DERIVED', 'Document too large for server extraction', { fileId, size: file.size });
    } else {
      try {
        const buffer = await fetchFileBuffer(env, file);
        const extracted = buffer
          ? await extractDocumentText(buffer, file.mimeType ?? '', file.name, maxChars, {
              describeImage: (image) => describeDocumentImage(env, userId || file.userId, image),
            })
          : null;
        if (extracted) {
          await db
            .update(files)
            .set({ documentText: extracted.text, extractVersion: extracted.version })
            .where(eq(files.id, fileId));
        }
      } catch (error) {
        logger.warn('AI_DERIVED', 'Document extraction failed', { fileId }, error);
      }
    }
  }

  // ── 图片 OCR（默认关闭，避免对所有图片调用视觉模型）──
  if (ocrAuto && file.mimeType?.startsWith('image/') && !file.ocrText) {
    try {
      await generateImageOcr(env, fileId, userId);
    } catch (error) {
      logger.warn('AI_DERIVED', 'Auto OCR failed', { fileId }, error);
    }
  }

  // ── 音视频转写（仅内置 Workers AI；外部 STT 留给后续适配器）──
  if (transcriptionAuto && !file.transcriptText) {
    const mime = file.mimeType ?? '';
    if ((mime.startsWith('audio/') || mime.startsWith('video/')) && transcriptionProvider === 'workers-ai') {
      const maxBytes = await getAiConfigNumber(env, 'ai.transcription.max_file_size_bytes', 25 * 1024 * 1024);
      if (file.size <= maxBytes) {
        try {
          await generateAudioTranscript(env, fileId, userId);
        } catch (error) {
          logger.warn('AI_DERIVED', 'Auto transcription failed', { fileId, mime }, error);
        }
      }
    }
  }
}
