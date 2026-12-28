/**
 * subagent.ts
 * 只读调研子代理（经 Socle agent 组件执行器运行工具调用循环）。
 *
 * 设计取舍：
 * - 不引入第二套工具执行器：复用 buildAgentTools 生成只读工具子集，转换为 Socle ToolDefinition 注入组件运行时；
 * - 子代理永远不拿到写工具，因此不会绕过主 Agent 的审批链路；
 * - 模型调用、工具调用循环、最大步数由 Socle 声明式组件 ossshelf.readonly-subagent 与 agent 执行器负责；
 * - 配额预扣、结算与 recordUsage 仍由 OSSshelf 维护。
 */

import type { JsonSchema } from '@socle/core';
import type { ToolDefinition } from '@socle/components';
import type { Env } from '../../types/env';
import { logger } from '@osshelf/shared';
import { AI_AGENT_DEFAULTS } from './aiConfigService';
import { TOOL_DEFINITIONS } from './agentTools';
import { buildAgentTools, normalizeParameters } from './toolAdapter';
import { runOssShelfReadonlySubagent } from './socleRuntime';
import { recordUsage, reserveAiQuota } from './usage';

export interface SubagentInput {
  task?: unknown;
  allowed_tools?: unknown;
}

export interface SubagentOptions {
  maxSteps: number;
  allowedTools: string[];
}

const DEFINITION_BY_NAME = new Map(TOOL_DEFINITIONS.map((definition) => [definition.function.name, definition]));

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
    const selected = Object.entries(nestedTools).filter(
      ([name]) => name !== 'run_subagent' && allowed.has(name)
    );

    if (selected.length === 0) {
      await reservation.release();
      return { error: '没有可用的只读工具' };
    }

    const tools: ToolDefinition[] = selected.map(([name, aiTool]) => {
      const definition = DEFINITION_BY_NAME.get(name);
      const execute = (aiTool as { execute?: (input: unknown) => unknown | Promise<unknown> }).execute;
      return {
        name,
        ...(typeof aiTool.description === 'string' && aiTool.description
          ? { description: aiTool.description }
          : definition?.function.description
            ? { description: definition.function.description }
            : {}),
        inputSchema: normalizeParameters(
          definition?.function.parameters ?? { type: 'object', properties: {} }
        ) as JsonSchema,
        execute: async (toolInput: unknown) => {
          if (typeof execute !== 'function') throw new Error(`工具 ${name} 缺少 execute`);
          return await execute(toolInput);
        },
      };
    });

    const startedAt = Date.now();
    const maxSteps = Math.max(
      1,
      Math.floor(options.maxSteps || AI_AGENT_DEFAULTS.subagentMaxSteps)
    );
    const result = await runOssShelfReadonlySubagent({
      env,
      userId,
      task,
      tools,
      maxSteps,
    });

    if (!result.ok) {
      await reservation.release();
      return { error: `子代理执行失败: ${(result.error ?? '未知错误').slice(0, 300)}` };
    }

    await recordUsage(env, {
      userId,
      feature: 'subagent',
      provider: result.provider,
      modelId: result.modelId,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      latencyMs: Date.now() - startedAt,
      status: 'completed',
    });
    await reservation.settle(result.usage.inputTokens + result.usage.outputTokens);

    return {
      result: result.text,
      steps: result.steps,
      _next_actions: ['如需执行写操作，回到主 Agent 按计划执行并等待审批'],
    };
  } catch (error) {
    await quota?.reservation?.release();
    logger.warn('AI_SUBAGENT', 'Read-only subagent failed', { userId }, error);
    return { error: `子代理执行失败: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}` };
  }
}
