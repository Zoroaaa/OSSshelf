/**
 * uiGuards.test.ts — UI 规范静态守卫
 *
 * 动机：手写弹窗（fixed inset-0）与 z-50 字面量会绕过 AppDialog 的焦点陷阱/滚动锁，
 * 并破坏语义层级 token。这里锁住“不新增”：
 *   - z-50 必须为 0（已全量迁移到 z-overlay）；
 *   - 手写弹窗已清零；新增文件必须使用 AppDialog/MobileDialog。
 *
 * 说明：`fixed inset-0` 也用于全屏查看器/抽屉/拖拽遮罩，这些不是对话框，
 * 强行套 AppDialog 会改变布局与锚定行为，因此单独登记在 NON_DIALOG_OVERLAYS。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 历史存量「手写弹窗」已全部迁移，基线清空；新增文件必须使用 AppDialog/MobileDialog。
const HANDWRITTEN_DIALOG_BASELINE = new Set<string>([]);

// 非对话框的全屏遮罩/查看器/抽屉。新增此类文件必须在此登记并写清原因。
const NON_DIALOG_OVERLAYS = new Set([
  'pages/Files.tsx', // 拖拽上传遮罩
  'pages/AIChat.tsx', // AI 聊天内文件预览容器
  'components/teams/TeamWorkspace.tsx', // 拖拽上传遮罩
  'components/files/FilePreview.tsx', // 全屏文件预览
  'components/files/LocalFilePreviewDialog.tsx', // 本地文件全屏预览
  'components/share/ShareFilePreview.tsx', // 分享页全屏预览
  'components/editor/FileEditor.tsx', // 全屏编辑器（内层保存确认已迁 AppDialog）
  'components/ai/chat/ChatSidebar.tsx', // 移动端侧边抽屉遮罩
  'components/layouts/MobileBottomNav.tsx', // 移动端菜单抽屉
  'components/files/MobileFilesToolbar.tsx', // FAB 背景遮罩
]);

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(tsx|ts)$/.test(entry.name) && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.test.tsx')
      ? [full]
      : [];
  });
}

const sourceFiles = walk(SRC_DIR);
const relative = (file: string) => path.relative(SRC_DIR, file).split(path.sep).join('/');

describe('UI 静态守卫', () => {
  it('不允许新增 z-50 字面量（统一使用语义层级 token）', () => {
    const offenders = sourceFiles.filter((f) => /\bz-50\b/.test(fs.readFileSync(f, 'utf8'))).map(relative);
    expect(offenders).toEqual([]);
  });

  it('手写弹窗只允许存量文件，新增文件必须使用 AppDialog/MobileDialog', () => {
    const offenders = sourceFiles
      .filter((f) => fs.readFileSync(f, 'utf8').includes('fixed inset-0'))
      .map(relative)
      // 弹窗基座与全局样式本身允许出现
      .filter((f) => !f.startsWith('components/ui/') && f !== 'index.css');
    const unexpected = offenders.filter(
      (f) => !HANDWRITTEN_DIALOG_BASELINE.has(f) && !NON_DIALOG_OVERLAYS.has(f)
    );
    expect(unexpected).toEqual([]);
  });
});
