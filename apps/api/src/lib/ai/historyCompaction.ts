/**
 * historyCompaction.ts
 * 历史压缩：超预算时先把旧消息摘要成要点，再保留最近原文。
 *
 * 与 trimMessagesByBudget 的区别：
 * - trim 直接丢弃最旧消息，长任务里会丢掉用户目标、文件路径与已完成步骤；
 * - compaction 把丢弃部分压成一段 system section，保留可继续工作的最小事实集。
 *
 * 约束：压缩失败必须静默回退到「直接裁剪」，不能因为压缩模型不可用而阻断对话。
 */

import type { UIMessage } from 'ai';
import type { Env } from '../../types/env';
import { logger } from '@osshelf/shared';
import { AI_AGENT_DEFAULTS, getAiConfigBoolean, getAiConfigNumber, getAiConfigString } from './aiConfigService';
import { estimateMessageTokens, type ContextBudget } from './contextBuilder';
import { completeText } from './modelRuntime';

export interface SplitMessagesResult {
  kept: UIMessage[];
  dropped: UIMessage[];
}

function extractText(message: UIMessage): string {
  const parts = Array.isArray(message.parts) ? message.parts : [];
  return parts
    .filter((part): part is { type: 'text'; text: string } => {
      return Boolean(part && typeof part === 'object' && (part as { type?: string }).type === 'text');
    })
    .map((part) => part.text)
    .join('\n')
    .trim();
}

/** 纯函数：与 trimMessagesByBudget 同口径，但同时返回被丢弃的消息，供摘要使用。 */
export function splitMessagesByBudget(
  messages: UIMessage[],
  budgetTokens: number,
  minKeepMessages: number,
  tokenEstimate: ContextBudget['tokenEstimate']
): SplitMessagesResult {
  const keep = Math.max(0, minKeepMessages);
  if (messages.length <= keep) return { kept: messages, dropped: [] };

  let total = messages.reduce((sum, message) => sum + estimateMessageTokens(message, tokenEstimate), 0);
  let start = 0;
  while (start < messages.length - keep && total > budgetTokens) {
    const oldest = messages[start];
    if (!oldest) break;
    total -= estimateMessageTokens(oldest, tokenEstimate);
    start++;
  }

  if (start === 0) return { kept: messages, dropped: [] };
  return { kept: messages.slice(start), dropped: messages.slice(0, start) };
}

/**
 * 把被丢弃的历史压成一段摘要 section。
 * 返回空字符串表示未启用/没有可压缩内容/压缩失败，调用方按普通裁剪继续。
 */
export async function compactDroppedMessages(
  env: Env,
  userId: string,
  dropped: UIMessage[],
  _budget: ContextBudget
): Promise<string> {
  if (dropped.length === 0) return '';

  const [enabled, maxTokens, modelId] = await Promise.all([
    getAiConfigBoolean(env, 'ai.agent.compaction_enabled', AI_AGENT_DEFAULTS.compactionEnabled),
    getAiConfigNumber(env, 'ai.agent.compaction_max_tokens', AI_AGENT_DEFAULTS.compactionMaxTokens),
    getAiConfigString(env, 'ai.agent.compaction_model', AI_AGENT_DEFAULTS.compactionModel),
  ]);
  if (!enabled) return '';

  const transcript = dropped
    .map((message) => {
      const text = extractText(message);
      return text ? `${message.role}: ${text}` : '';
    })
    .filter(Boolean)
    .join('\n')
    .slice(0, 24_000);
  if (!transcript) return '';

  const summaryChars = Math.max(400, Math.floor(Math.max(200, maxTokens) * 4));

  try {
    const result = await completeText(
      env,
      userId,
      {
        messages: [
          {
            role: 'system',
            content:
              '你是对话压缩器。把旧对话压缩成可继续工作的要点，必须保留：用户目标、已确认事实、文件/路径、已完成操作、未完成步骤、关键结论。不要编造，不要输出与任务无关的寒暄。',
          },
          { role: 'user', content: transcript },
        ],
        temperature: 0.2,
        featureType: 'chat',
      },
      modelId ? { modelId } : {}
    );

    const summary = result.content.trim().slice(0, summaryChars);
    if (!summary) return '';
    return `## 历史对话摘要\n${summary}`;
  } catch (error) {
    logger.warn('AI_COMPACTION', 'History compaction failed, falling back to plain trim', { userId }, error);
    return '';
  }
}
