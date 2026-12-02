/**
 * IndexProcessingTab.tsx
 * 索引与处理标签页组件
 *
 * 功能:
 * - AI未配置警告提示
 * - 处理建议
 * - 统计卡片网格（使用 StatsCard）
 * - 一键索引区域（使用 TaskProgress）
 *
 * 功能模型配置已拆到独立的「功能模型」标签页（FeatureModelsTab）。
 */

import {
  AlertCircle,
  Loader2,
  FileText,
  Image as ImageIcon,
  File,
  Music,
  Play,
  Database,
  BarChart3,
  RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { StatsCard } from './StatsCard';
import { TaskProgress } from './TaskProgress';
import type { AIIndexTask, AISummarizeTask, AITagsTask, AIIndexStats } from '@/services/api';

interface IndexProcessingTabProps {
  isAIAvailable: boolean;
  onSwitchToModels: () => void;
  stats: AIIndexStats | null;
  task: AIIndexTask | null;
  summarizeTask: AISummarizeTask | null;
  tagsTask: AITagsTask | null;
  isStartingSummarize: boolean;
  isStartingTags: boolean;
  queueConfigured: boolean;
  onStartSummarize: () => void;
  onRebuildSummaries: () => void;
  onStartTags: () => void;
  onRebuildTags: () => void;
  onStartIndex: () => void;
  onRebuildIndex: () => void;
  onCancelSummarize: () => void;
  onCancelTags: () => void;
  onCancelIndex: () => void;
}

export function IndexProcessingTab({
  isAIAvailable,
  onSwitchToModels,
  stats,
  task,
  summarizeTask,
  tagsTask,
  isStartingSummarize,
  isStartingTags,
  queueConfigured,
  onStartSummarize,
  onRebuildSummaries,
  onStartTags,
  onRebuildTags,
  onStartIndex,
  onRebuildIndex,
  onCancelSummarize,
  onCancelTags,
  onCancelIndex,
}: IndexProcessingTabProps) {
  if (!isAIAvailable) {
    return (
      <div className="space-y-6">
        <div className="border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 rounded-lg p-4">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-amber-800 dark:text-amber-200">AI 功能未配置</p>
              <p className="text-sm text-amber-700 dark:text-amber-300 mt-1">
                请先在「模型」标签页添加并激活一个 AI 模型，或在 Cloudflare Dashboard 中配置 AI 和 Vectorize 绑定
              </p>
              <Button variant="outline" size="sm" className="mt-2" onClick={onSwitchToModels}>
                前往配置模型
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {!queueConfigured && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
          <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-destructive" />
          <div>
            <p className="text-sm font-medium text-destructive">AI 任务队列未配置</p>
            <p className="mt-1 text-sm text-muted-foreground">
              批量摘要、批量标签、一键索引依赖 Cloudflare Queues（AI_TASKS_QUEUE 绑定），当前环境未绑定，
              批量任务无法入队。请补齐 wrangler 配置后重新部署。
            </p>
          </div>
        </div>
      )}

      <div className="bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
        <p className="text-sm font-medium text-blue-800 dark:text-blue-200 mb-2">💡 建议处理顺序</p>
        <ol className="text-sm text-blue-700 dark:text-blue-300 space-y-1 list-decimal list-inside">
          <li>批量生成文档摘要（可编辑文本、Office、PDF；Office 内嵌图片也会生成描述）</li>
          <li>批量生成音频摘要（先转写为文本再概括，视频暂不支持）</li>
          <li>批量生成图片标签 + 描述（增强图片搜索能力）</li>
          <li>执行一键索引（建立完整向量索引）</li>
        </ol>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <StatsCard
          title="可编辑文件"
          icon={<FileText className="h-5 w-5 text-blue-500" />}
          description="含可编辑文本、Office（docx/pptx/xlsx）与 PDF；Office 内嵌图片也会生成描述"
          total={stats?.editable.total || 0}
          items={[
            { label: '未生成摘要', count: stats?.editable.noSummary || 0, color: 'text-amber-600' },
            { label: '未索引', count: stats?.editable.notIndexed || 0, color: 'text-red-600' },
          ]}
          actionButton={
            <div className="pt-3 border-t mt-3 space-y-2">
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                onClick={onStartSummarize}
                disabled={isStartingSummarize || summarizeTask?.status === 'running' || !queueConfigured}
              >
                {isStartingSummarize || summarizeTask?.status === 'running' ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    处理中...
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 mr-2" />
                    批量生成摘要
                  </>
                )}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="w-full"
                onClick={onRebuildSummaries}
                disabled={isStartingSummarize || summarizeTask?.status === 'running' || !queueConfigured}
              >
                <RefreshCw className="h-3.5 w-3.5 mr-2" />
                重建全部摘要
              </Button>
              {summarizeTask && summarizeTask.status !== 'idle' && (
                <TaskProgress task={summarizeTask} onCancel={onCancelSummarize} />
              )}
            </div>
          }
        />

        <StatsCard
          title="图片文件"
          icon={<ImageIcon className="h-5 w-5 text-green-500" />}
          description="标签 + 描述：生成标签时同时生成图片描述，描述写入 AI 摘要并参与索引"
          total={stats?.image.total || 0}
          items={[
            { label: '未生成标签', count: stats?.image.noTags || 0, color: 'text-amber-600' },
            { label: '未索引', count: stats?.image.notIndexed || 0, color: 'text-red-600' },
          ]}
          actionButton={
            <div className="pt-3 border-t mt-3">
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                onClick={onStartTags}
                disabled={isStartingTags || tagsTask?.status === 'running' || !queueConfigured}
              >
                {isStartingTags || tagsTask?.status === 'running' ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    处理中...
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 mr-2" />
                    批量生成标签 + 描述
                  </>
                )}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="w-full mt-2"
                onClick={onRebuildTags}
                disabled={isStartingTags || tagsTask?.status === 'running' || !queueConfigured}
              >
                <RefreshCw className="h-3.5 w-3.5 mr-2" />
                重建全部标签与描述
              </Button>
              {tagsTask && tagsTask.status !== 'idle' && <TaskProgress task={tagsTask} onCancel={onCancelTags} />}
            </div>
          }
        />

        <StatsCard
          title="音频文件"
          icon={<Music className="h-5 w-5 text-purple-500" />}
          description="先转写为文本再生成摘要；视频只读音轨，暂不生成摘要"
          total={stats?.audio.total || 0}
          items={[
            { label: '未生成摘要', count: stats?.audio.noSummary || 0, color: 'text-amber-600' },
            { label: '未索引', count: stats?.audio.notIndexed || 0, color: 'text-red-600' },
          ]}
          actionButton={
            <div className="pt-3 border-t mt-3">
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                onClick={onStartSummarize}
                disabled={isStartingSummarize || summarizeTask?.status === 'running' || !queueConfigured}
              >
                <Play className="h-4 w-4 mr-2" />
                批量生成摘要
              </Button>
              {summarizeTask && summarizeTask.status !== 'idle' && (
                <TaskProgress task={summarizeTask} onCancel={onCancelSummarize} />
              )}
            </div>
          }
        />

        <StatsCard
          title="其他文件"
          icon={<File className="h-5 w-5 text-gray-500" />}
          total={stats?.other.total || 0}
          items={[{ label: '未索引', count: stats?.other.notIndexed || 0, color: 'text-red-600' }]}
        />
      </div>

      <div className="border rounded-lg p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex-1">
            <p className="font-medium flex items-center gap-2 text-base sm:text-lg">
              <Database className="h-5 w-5" />
              语义搜索索引
            </p>
            <p className="text-sm text-muted-foreground mt-1">
              为所有文件建立向量索引，支持智能语义搜索。建议先完成摘要和标签生成后再执行。
            </p>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <Button
              variant="outline"
              onClick={onRebuildIndex}
              disabled={task?.status === 'running' || !queueConfigured}
              className="w-full sm:w-auto"
            >
              <RefreshCw className="h-4 w-4 mr-2" />
              重建全部索引
            </Button>
            <Button
              variant="default"
              onClick={onStartIndex}
              disabled={task?.status === 'running' || !queueConfigured}
              className="w-full sm:w-auto"
            >
              <Database className="h-4 w-4 mr-2" />
              一键生成索引
            </Button>
          </div>
        </div>

        {task && task.status !== 'idle' && <TaskProgress task={task} onCancel={onCancelIndex} />}
      </div>

      {stats && (
        <div className="border rounded-lg p-4 sm:p-6">
          <h3 className="font-medium mb-4 flex items-center gap-2">
            <BarChart3 className="h-5 w-5" />
            文件处理总览
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="text-center p-3 bg-muted/40 rounded-lg">
              <p className="text-2xl sm:text-3xl font-bold text-blue-600">
                {(stats.editable.total || 0) +
                  (stats.image.total || 0) +
                  (stats.audio.total || 0) +
                  (stats.other.total || 0)}
              </p>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1">总文件数</p>
            </div>
            <div className="text-center p-3 bg-muted/40 rounded-lg">
              <p className="text-2xl sm:text-3xl font-bold text-green-600">
                {stats.editable.noSummary + stats.image.noTags + stats.audio.noSummary}
              </p>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1">待处理</p>
            </div>
            <div className="text-center p-3 bg-muted/40 rounded-lg">
              <p className="text-2xl sm:text-3xl font-bold text-amber-600">
                {stats.editable.notIndexed +
                  stats.image.notIndexed +
                  stats.audio.notIndexed +
                  stats.other.notIndexed}
              </p>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1">待索引</p>
            </div>
            <div className="text-center p-3 bg-muted/40 rounded-lg">
              <p className="text-2xl sm:text-3xl font-bold text-purple-600">
                {Math.round(
                  ((stats.editable.total -
                    stats.editable.notIndexed +
                    stats.image.total -
                    stats.image.notIndexed +
                    stats.audio.total -
                    stats.audio.notIndexed +
                    stats.other.total -
                    stats.other.notIndexed) /
                    (stats.editable.total +
                      stats.image.total +
                      stats.audio.total +
                      stats.other.total || 1)) *
                    100
                )}
                %
              </p>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1">完成率</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
