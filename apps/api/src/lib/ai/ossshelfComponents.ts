/**
 * ossshelfComponents.ts — OSSshelf AI 功能的 Socle 声明式组件 manifest
 *
 * 约束：
 * - manifest 与 Socle 仓库 component-packages/ossshelf-ai 同源；
 * - 摘要 / 图片理解 / OCR / 重命名 / 转写 / 向量化 / 只读子代理统一经 Socle 组件执行器调用；
 * - 不承载业务后处理（解析标签、过滤建议、配额与用量记账仍在 OSSshelf）。
 */
import { parseComponentManifest, type ComponentManifest } from '@socle/components';
import fileSummaryJson from './ossshelf-ai/file-summary.json';
import imageCaptionJson from './ossshelf-ai/image-caption.json';
import imageTagsJson from './ossshelf-ai/image-tags.json';
import imageOcrJson from './ossshelf-ai/image-ocr.json';
import renameFileJson from './ossshelf-ai/rename-file.json';
import renameContentJson from './ossshelf-ai/rename-content.json';
import transcribeJson from './ossshelf-ai/transcribe.json';
import embedJson from './ossshelf-ai/embed.json';
import readonlySubagentJson from './ossshelf-ai/readonly-subagent.json';

function manifestOf(raw: unknown): ComponentManifest {
  return parseComponentManifest(raw);
}

export const OSSSHELF_COMPONENTS = {
  fileSummary: manifestOf(fileSummaryJson),
  imageCaption: manifestOf(imageCaptionJson),
  imageTags: manifestOf(imageTagsJson),
  imageOcr: manifestOf(imageOcrJson),
  renameFile: manifestOf(renameFileJson),
  renameContent: manifestOf(renameContentJson),
  transcribe: manifestOf(transcribeJson),
  embed: manifestOf(embedJson),
  readonlySubagent: manifestOf(readonlySubagentJson),
} as const;

export const OSSSHELF_COMPONENT_IDS = {
  fileSummary: 'ossshelf.file-summary',
  imageCaption: 'ossshelf.image-caption',
  imageTags: 'ossshelf.image-tags',
  imageOcr: 'ossshelf.image-ocr',
  renameFile: 'ossshelf.rename-file',
  renameContent: 'ossshelf.rename-content',
  transcribe: 'ossshelf.transcribe',
  embed: 'ossshelf.embed',
  readonlySubagent: 'ossshelf.readonly-subagent',
} as const;
