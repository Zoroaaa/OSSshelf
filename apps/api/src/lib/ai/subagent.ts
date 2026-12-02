/**
 * subagent.ts
 * 只读调研子代理。
 *
 * 设计取舍：
 * - 不引入第二套工具执行器，直接复用 buildAgentTools 生成只读工具子集；
 * - 子代理永远不拿到写工具，因此不会绕过主 Agent 的审批链路；
 * - 独立步数预算，避免调研把主对话的 maxSteps 吃光。
 *
 * 风险：子代理内部再调用 run_subagent 会递归；这里始终过滤掉该工具。
 */

import { generateText, stepCountIs } from 'ai';
import type { Env } from '../../types/env';
import { logger } from '@osshelf/shared';
import { AI_AGENT_DEFAULTS } from './aiConfigService';
import { resolveModelRuntimeWithFallback } from './modelRuntime';
import { recordUsage, reserveAiQuota } from './usage';
import { buildAgentTools } from './toolAdapter';

const SUBAGENT_SYSTEM_PROMPT =
  '你是只读调研子代理。只能搜索与读取文件，不能创建、修改、删除或分享。' +
  '用简洁中文汇报事实、文件路径与关键结论；找不到时明确说找不到，不要编造。';

export interface SubagentInput {
  task?: unknown;
  allowed_tools?: unknown;
}

export interface SubagentOptions {
  maxSteps: number;
  allowedTools: string[];
}

export async function runReadOnlySubagent(
  env: Env,
  userId: string,
  input: SubagentInput,
  options: SubagentOptions
): Promise<unknown> {
  const task = typeof input.task === 'string' ? input.task.trim() : '';
  if (!task) return { error: '缺少必要参数: task' };

  const baseAllowed = new Set(options.allowedTools);
  const requested = Array.isArray(input.allowed_tools)
    ? input.allowed_tools.filter((name): name is string => typeof name === 'string')
    : options.allowedTools;
  const allowed = new Set(requested.filter((name) => baseAllowed.has(name)));
  if (allowed.size === 0) return { error: '没有可用的只读工具' };

  let quota: Awaited<ReturnType<typeof reserveAiQuota>> | null = null;
  try {
    // 子代理是额外模型调用，仍走同一套配额：预扣、结算、异常回滚。
    quota = await reserveAiQuota(env, userId, {
      estimatedTokens: Math.max(1_000, task.length * 2),
      countRequest: false,
    });
    if (!quota.allowed || !quota.reservation) {
      return { error: '今日 AI Token 配额已用完，子代理未执行' };
    }
    const reservation = quota.reservation;

    const nestedTools = await buildAgentTools(env, userId, { query: task });
    const tools = Object.fromEntries(
      Object.entries(nestedTools).filter(([name]) => name !== 'run_subagent' && allowed.has(name))
    );

    if (Object.keys(tools).length === 0) {
      await reservation.release();
      return { error: '没有可用的只读工具' };
    }

    const { model, config } = await resolveModelRuntimeWithFallback(env, userId);
    const startedAt = Date.now();

    const result = await generateText({
      model,
      system: SUBAGENT_SYSTEM_PROMPT,
      prompt: task,
      tools,
      stopWhen: stepCountIs(Math.max(1, Math.floor(options.maxSteps || AI_AGENT_DEFAULTS.subagentMaxSteps))),
      maxRetries: 1,
    });

    const usage = result.totalUsage ?? result.usage;
    await recordUsage(env, {
      userId,
      feature: 'subagent',
      provider: config.provider,
      modelId: config.modelId,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      latencyMs: Date.now() - startedAt,
      status: 'completed',
    });
    await reservation.settle((usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0));

    return {
      result: result.text,
      steps: result.steps?.length ?? 0,
      _next_actions: ['如需执行写操作，回到主 Agent 按计划执行并等待审批'],
    };
  } catch (error) {
    await quota?.reservation?.release();
    logger.warn('AI_SUBAGENT', 'Read-only subagent failed', { userId }, error);
    return { error: `子代理执行失败: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}` };
  }
}
