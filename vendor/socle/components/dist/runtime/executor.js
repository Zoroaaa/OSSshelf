import { extractJson, validateJsonSchema, } from '@socle/core';
import { describeIssues, makeFailure, messageOf, } from './errors.js';
import { runHookChain } from './hooks.js';
import { resolveComponentConfig } from './overrides.js';
import { isPlainObject } from '../manifest/schema.js';
import { renderPromptTemplate } from '../manifest/template.js';
const DATA_URL_RE = /^data:[\w.+-]+\/[\w.+-]+;base64,/i;
const PDF_DATA_URL_RE = /^data:application\/pdf;base64,/i;
function extractOutputText(value) {
    if (typeof value === 'string')
        return value;
    if (isPlainObject(value) && typeof value.content === 'string')
        return value.content;
    return undefined;
}
function extractOperationText(operation, value) {
    if (operation === 'transcribe' && isPlainObject(value) && typeof value.text === 'string')
        return value.text;
    return undefined;
}
function renderPromptContent(config, input) {
    const userContent = renderPromptTemplate(config.prompt.template, { input, params: config.params });
    const systemContent = config.prompt.system === undefined
        ? undefined
        : renderPromptTemplate(config.prompt.system, { input, params: config.params });
    const imageUrls = [];
    for (const template of config.prompt.images ?? []) {
        const rendered = renderPromptTemplate(template, { input, params: config.params }).trim();
        if (!DATA_URL_RE.test(rendered)) {
            throw new Error(`图片附件模板渲染结果必须是 base64 data URL（实际：${rendered.slice(0, 40)}）`);
        }
        imageUrls.push(rendered);
    }
    return {
        ...(systemContent !== undefined ? { systemContent } : {}),
        userContent,
        imageUrls,
    };
}
function buildChatMessages(rendered) {
    const messages = [];
    if (rendered.systemContent !== undefined && rendered.systemContent.trim()) {
        messages.push({ role: 'system', content: rendered.systemContent });
    }
    if (rendered.imageUrls.length === 0) {
        messages.push({ role: 'user', content: rendered.userContent });
    }
    else {
        const parts = [];
        if (rendered.userContent)
            parts.push({ type: 'text', text: rendered.userContent });
        for (const dataUrl of rendered.imageUrls)
            parts.push({ type: 'image', dataUrl });
        messages.push({ role: 'user', content: parts });
    }
    return messages;
}
function baseResult(manifest) {
    return { componentId: manifest.id, componentVersion: manifest.version };
}
function failResult(base, failure, extra = {}) {
    return { ok: false, ...base, error: failure, ...extra };
}
function validateInputSchema(manifest, input) {
    return validateJsonSchema(manifest.input.schema, input);
}
function invocationFailure(manifest, result, extra = {}) {
    const base = baseResult(manifest);
    const kernelError = result.error ?? { code: 'MODEL_ERROR', message: '模型调用失败' };
    const code = kernelError.code === 'INVALID_OUTPUT' ? 'INVALID_OUTPUT' : 'INVOCATION_FAILED';
    const message = kernelError.code === 'INVALID_OUTPUT'
        ? `模型输出未通过组件「${manifest.id}」的 output schema 校验：${kernelError.message}`
        : kernelError.message;
    // 内核所有目标失败时返回 MODEL_ERROR，真正的失败原因在 cause（如 AUTH / SERVER）
    const cause = kernelError.code === 'MODEL_ERROR' && kernelError.cause ? kernelError.cause : kernelError.code;
    return failResult(base, {
        code,
        message,
        cause,
        ...(kernelError.target !== undefined ? { target: kernelError.target } : {}),
    }, { ...extra, trace: result.trace });
}
async function validateAndHookValue(params) {
    const { manifest, config, input, rawText, trace, context, ctx, validator } = params;
    const base = baseResult(manifest);
    const extra = {
        params: config.params,
        ...(rawText !== undefined ? { rawText } : {}),
        ...(params.extra ?? {}),
        ...trace ? { trace } : {},
    };
    const preHookIssues = validateJsonSchema(manifest.output.schema, params.value);
    if (preHookIssues.length > 0) {
        return failResult(base, {
            code: 'INVALID_OUTPUT',
            message: `模型输出不满足组件「${manifest.id}」的 output schema：${describeIssues(preHookIssues)}`,
            issues: preHookIssues,
        }, extra);
    }
    if (validator && !safeValidate(validator, params.value)) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '模型输出未通过宿主校验'), extra);
    }
    let value = params.value;
    const hookIds = manifest.requires?.hooks ?? [];
    if (hookIds.length > 0) {
        const hookCtx = {
            componentId: manifest.id,
            componentVersion: manifest.version,
            manifest,
            input,
            params: config.params,
            modelText: rawText ?? '',
            trace,
            logger: context.logger,
            ...(ctx?.signal !== undefined ? { signal: ctx.signal } : {}),
            ...(ctx?.meta !== undefined ? { meta: ctx.meta } : {}),
        };
        const hookResult = await runHookChain(hookIds, context.hooks, value, hookCtx);
        if (!hookResult.ok) {
            return failResult(base, hookResult.failure, extra);
        }
        value = hookResult.value;
    }
    const postHookIssues = validateJsonSchema(manifest.output.schema, value);
    if (postHookIssues.length > 0) {
        return failResult(base, {
            code: 'INVALID_OUTPUT',
            message: `后处理输出不满足组件「${manifest.id}」的 output schema：${describeIssues(postHookIssues)}`,
            issues: postHookIssues,
        }, extra);
    }
    if (validator && !safeValidate(validator, value)) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '后处理输出未通过宿主校验'), extra);
    }
    return {
        ok: true,
        ...base,
        value,
        ...extra,
    };
}
function safeValidate(validator, value) {
    try {
        return validator(value);
    }
    catch {
        return false;
    }
}
function withHostValidator(layers, validator) {
    if (!validator)
        return layers;
    const callLayer = layers.call ?? {};
    return {
        ...layers,
        call: {
            ...callLayer,
            output: { ...(callLayer.output ?? {}), validate: validator },
        },
    };
}
function resolveFailure(base, failure) {
    return failResult(base, failure);
}
function prepareExecution(request) {
    const { manifest, input } = request;
    const base = baseResult(manifest);
    const inputIssues = validateInputSchema(manifest, input);
    if (inputIssues.length > 0) {
        return {
            ok: false,
            result: failResult(base, {
                code: 'INVALID_INPUT',
                message: `输入不满足组件「${manifest.id}」的 input schema：${describeIssues(inputIssues)}`,
                issues: inputIssues,
            }),
        };
    }
    const resolved = resolveComponentConfig(manifest, request.layers);
    if (!resolved.ok)
        return { ok: false, result: resolveFailure(base, resolved.failure) };
    return { ok: true, config: resolved.config };
}
/**
 * 内置 single-shot 执行器：
 * 校验输入 → 解析四层覆盖（params / prompt / model）→ 渲染 prompt（可选图片附件）
 * → 内核调用（json 输出由内核按 schema 预校验，text 输出交给执行器）→ 解析校验
 * → 按声明顺序运行后处理 hooks → 最终输出校验。
 */
export async function runSingleShot(request, context) {
    const { manifest, input } = request;
    const base = baseResult(manifest);
    const prepared = prepareExecution(request);
    if (!prepared.ok)
        return prepared.result;
    const { config } = prepared;
    if (config.operation !== 'chat') {
        return failResult(base, makeFailure('EXECUTOR_FAILED', `single-shot 执行器仅支持 chat 操作，实际为「${config.operation}」`));
    }
    let messages;
    try {
        messages = buildChatMessages(renderPromptContent(config, input));
    }
    catch (error) {
        return failResult(base, makeFailure('TEMPLATE_ERROR', messageOf(error)), { params: config.params });
    }
    const kernelLayers = request.outputValidator && config.outputFormat === 'json'
        ? withHostValidator(config.policyLayers, request.outputValidator)
        : config.policyLayers;
    const handle = context.kernel.invoke(config.operation, { messages }, kernelLayers, request.ctx ?? {});
    const result = await handle.result;
    if (!result.ok)
        return invocationFailure(manifest, result, { params: config.params });
    const rawText = extractOutputText(result.value);
    if (rawText === undefined) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '模型调用成功但未返回可用文本'), { params: config.params, trace: result.trace });
    }
    if (config.outputFormat === 'text') {
        return validateAndHookValue({
            manifest,
            config,
            input,
            rawText,
            value: rawText,
            trace: result.trace,
            context,
            ctx: request.ctx,
            validator: request.outputValidator,
        });
    }
    const parsed = extractJson(rawText);
    if (!parsed.ok) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '模型输出不是有效 JSON'), { params: config.params, trace: result.trace, rawText });
    }
    return validateAndHookValue({
        manifest,
        config,
        input,
        rawText,
        value: parsed.value,
        trace: result.trace,
        context,
        ctx: request.ctx,
        validator: request.outputValidator,
    });
}
async function runOperationExecutor(request, context, expectedOperation) {
    const { manifest, input } = request;
    const base = baseResult(manifest);
    const prepared = prepareExecution(request);
    if (!prepared.ok)
        return prepared.result;
    const { config } = prepared;
    if (config.operation !== expectedOperation) {
        return failResult(base, makeFailure('EXECUTOR_FAILED', `执行器「${expectedOperation}」需要 operation 为「${expectedOperation}」，实际为「${config.operation}」`));
    }
    const handle = context.kernel.invoke(config.operation, input, config.policyLayers, request.ctx ?? {});
    const result = await handle.result;
    if (!result.ok)
        return invocationFailure(manifest, result, { params: config.params });
    const rawText = extractOperationText(config.operation, result.value);
    return validateAndHookValue({
        manifest,
        config,
        input,
        rawText,
        value: result.value,
        trace: result.trace,
        context,
        ctx: request.ctx,
        validator: request.outputValidator,
    });
}
export async function runEmbed(request, context) {
    return runOperationExecutor(request, context, 'embed');
}
export async function runTranscribe(request, context) {
    return runOperationExecutor(request, context, 'transcribe');
}
export async function runImage(request, context) {
    return runOperationExecutor(request, context, 'image');
}
/**
 * 组件无副作用预览：校验输入、合并四层覆盖、渲染 prompt（含图片附件模板）并返回生效策略，
 * 不发起任何模型调用，适合调试台与控制台在运行前确认最终提示词与参数。
 */
export function previewComponent(manifest, request) {
    const base = baseResult(manifest);
    const executorId = manifest.requires?.executor ?? manifest.kind;
    const prepared = prepareExecution({ manifest, input: request.input, ...(request.layers !== undefined ? { layers: request.layers } : {}) });
    if (!prepared.ok) {
        return {
            ok: false,
            ...base,
            executorId,
            ...(prepared.result.error !== undefined ? { error: prepared.result.error } : {}),
        };
    }
    const { config } = prepared;
    let rendered;
    try {
        rendered = renderPromptContent(config, request.input);
    }
    catch (error) {
        return {
            ok: false,
            ...base,
            executorId,
            operation: config.operation,
            outputFormat: config.outputFormat,
            params: config.params,
            error: makeFailure('TEMPLATE_ERROR', messageOf(error)),
        };
    }
    return {
        ok: true,
        ...base,
        executorId,
        operation: config.operation,
        outputFormat: config.outputFormat,
        params: config.params,
        prompt: {
            ...(rendered.systemContent !== undefined ? { system: rendered.systemContent } : {}),
            user: rendered.userContent,
            images: rendered.imageUrls,
        },
        policy: config.policy,
        ...(config.agent !== undefined ? { agent: config.agent } : {}),
    };
}
function normalizeAgentContentParts(raw, basePath, issues) {
    if (!Array.isArray(raw)) {
        issues.push({ path: basePath, message: 'content 必须是字符串或内容数组' });
        return undefined;
    }
    const parts = [];
    raw.forEach((part, index) => {
        const partPath = `${basePath}[${index}]`;
        if (!isPlainObject(part)) {
            issues.push({ path: partPath, message: '内容项必须是对象' });
            return;
        }
        if (part.type === 'text') {
            if (typeof part.text !== 'string') {
                issues.push({ path: `${partPath}.text`, message: 'text 必须是字符串' });
                return;
            }
            parts.push({ type: 'text', text: part.text });
            return;
        }
        if (part.type === 'image') {
            if (typeof part.dataUrl !== 'string' || !DATA_URL_RE.test(part.dataUrl)) {
                issues.push({ path: `${partPath}.dataUrl`, message: '图片 dataUrl 必须是 base64 data URL' });
                return;
            }
            if (part.detail !== undefined && part.detail !== 'auto' && part.detail !== 'low' && part.detail !== 'high') {
                issues.push({ path: `${partPath}.detail`, message: 'detail 仅支持 auto / low / high' });
                return;
            }
            parts.push({
                type: 'image',
                dataUrl: part.dataUrl,
                ...(part.detail !== undefined ? { detail: part.detail } : {}),
            });
            return;
        }
        if (part.type === 'file') {
            if (typeof part.dataUrl !== 'string' || !PDF_DATA_URL_RE.test(part.dataUrl)) {
                issues.push({ path: `${partPath}.dataUrl`, message: '文件 dataUrl 必须是 base64 PDF data URL' });
                return;
            }
            if (part.filename !== undefined && (typeof part.filename !== 'string' || !part.filename.trim())) {
                issues.push({ path: `${partPath}.filename`, message: 'filename 必须是非空字符串' });
                return;
            }
            parts.push({
                type: 'file',
                dataUrl: part.dataUrl,
                ...(part.filename !== undefined ? { filename: part.filename } : {}),
            });
            return;
        }
        issues.push({ path: `${partPath}.type`, message: 'type 仅支持 text / image / file' });
    });
    return parts;
}
function normalizeAgentInputMessages(raw, issues) {
    if (!Array.isArray(raw)) {
        issues.push({ path: '$.messages', message: 'messages 必须是数组' });
        return [];
    }
    const messages = [];
    raw.forEach((item, index) => {
        if (!isPlainObject(item)) {
            issues.push({ path: `$.messages[${index}]`, message: '消息必须是对象' });
            return;
        }
        const role = item.role;
        if (role !== 'system' && role !== 'user' && role !== 'assistant') {
            issues.push({ path: `$.messages[${index}].role`, message: 'role 仅支持 system / user / assistant' });
            return;
        }
        const content = item.content;
        if (typeof content === 'string') {
            messages.push({ role, content });
            return;
        }
        const parts = normalizeAgentContentParts(content, `$.messages[${index}].content`, issues);
        if (parts !== undefined)
            messages.push({ role, content: parts });
    });
    return messages;
}
function mergeInvocationTrace(previous, current) {
    if (!previous) {
        return {
            operation: current.operation,
            attempts: [...current.attempts],
            skipped: [...current.skipped],
            usage: { ...current.usage },
            startedAt: current.startedAt,
            durationMs: current.durationMs,
        };
    }
    return {
        operation: current.operation,
        attempts: [...previous.attempts, ...current.attempts],
        skipped: [...previous.skipped, ...current.skipped],
        usage: {
            inputTokens: previous.usage.inputTokens + current.usage.inputTokens,
            outputTokens: previous.usage.outputTokens + current.usage.outputTokens,
        },
        startedAt: Math.min(previous.startedAt, current.startedAt),
        durationMs: previous.durationMs + current.durationMs,
    };
}
function serializeToolResult(value) {
    if (typeof value === 'string')
        return value;
    try {
        const serialized = JSON.stringify(value);
        return serialized === undefined ? 'null' : serialized;
    }
    catch {
        return String(value);
    }
}
/**
 * 内置 agent 执行器：
 * 渲染系统提示词与输入消息 → 把宿主注册的工具转成 chat tools → 循环调用内核 chat
 * → 模型返回 toolCalls 时依次执行工具并回填 tool 消息 → 无 toolCalls 时按 output 约定产出最终值。
 * requires.tools 声明工具名时只暴露这些工具；省略时暴露宿主注册的全部工具。
 */
export async function runAgent(request, context) {
    const { manifest, input } = request;
    const base = baseResult(manifest);
    const prepared = prepareExecution(request);
    if (!prepared.ok)
        return prepared.result;
    const { config } = prepared;
    if (config.operation !== 'chat') {
        return failResult(base, makeFailure('EXECUTOR_FAILED', `agent 执行器仅支持 chat 操作，实际为「${config.operation}」`));
    }
    let rendered;
    try {
        rendered = renderPromptContent(config, input);
    }
    catch (error) {
        return failResult(base, makeFailure('TEMPLATE_ERROR', messageOf(error)), { params: config.params });
    }
    let messages;
    const inputRecord = isPlainObject(input) ? input : {};
    const inputMessages = inputRecord.messages;
    if (Array.isArray(inputMessages) && inputMessages.length > 0) {
        const messageIssues = [];
        const normalized = normalizeAgentInputMessages(inputMessages, messageIssues);
        if (messageIssues.length > 0) {
            return failResult(base, makeFailure('INVALID_INPUT', `agent 输入消息无效：${describeIssues(messageIssues)}`, { issues: messageIssues }), { params: config.params });
        }
        messages = normalized;
        if (rendered.systemContent !== undefined &&
            rendered.systemContent.trim() &&
            !messages.some(message => message.role === 'system')) {
            messages = [{ role: 'system', content: rendered.systemContent }, ...messages];
        }
    }
    else {
        messages = buildChatMessages(rendered);
    }
    const requiredToolNames = manifest.requires?.tools ?? [];
    const selectedTools = [];
    if (requiredToolNames.length > 0) {
        for (const name of requiredToolNames) {
            const tool = context.tools.get(name);
            if (!tool) {
                return failResult(base, makeFailure('EXECUTOR_FAILED', `缺少工具：${name}`), { params: config.params });
            }
            selectedTools.push(tool);
        }
    }
    else {
        selectedTools.push(...context.tools.values());
    }
    // 执行期严格限定在 allowedToolMap：防止模型幻觉或提示词注入越权调用 requires.tools 之外的宿主工具
    const allowedToolMap = new Map(selectedTools.map(tool => [tool.name, tool]));
    const toolDefinitions = selectedTools.map(tool => ({
        name: tool.name,
        ...(tool.description !== undefined ? { description: tool.description } : {}),
        parameters: tool.inputSchema ?? { type: 'object', properties: {} },
    }));
    const maxSteps = config.agent?.maxSteps ?? manifest.agent?.maxSteps ?? 8;
    const toolChoice = config.agent?.toolChoice ?? manifest.agent?.toolChoice ?? 'auto';
    // agent 中间步骤可能返回 toolCalls（无正文），不能把输出 schema 交给内核预校验
    const callLayer = { ...(config.policyLayers.call ?? {}) };
    delete callLayer.output;
    const layers = { ...config.policyLayers, call: callLayer };
    const toolCallRecords = [];
    let steps = 0;
    let finalText = '';
    let totalTrace;
    while (steps < maxSteps) {
        steps += 1;
        const payload = {
            messages,
            ...(toolDefinitions.length > 0
                ? { tools: toolDefinitions, ...(toolChoice !== undefined ? { toolChoice } : {}) }
                : {}),
        };
        const handle = context.kernel.invoke('chat', payload, layers, request.ctx ?? {});
        const result = await handle.result;
        totalTrace = mergeInvocationTrace(totalTrace, result.trace);
        if (!result.ok) {
            return invocationFailure(manifest, { ...result, trace: totalTrace }, {
                params: config.params,
                agent: { steps, toolCalls: toolCallRecords },
            });
        }
        const value = result.value;
        if (!value || typeof value.content !== 'string') {
            return failResult(base, makeFailure('INVALID_OUTPUT', '模型调用成功但未返回可用文本'), {
                params: config.params,
                trace: totalTrace,
                agent: { steps, toolCalls: toolCallRecords },
            });
        }
        const content = value.content;
        const toolCalls = value.toolCalls ?? [];
        if (toolCalls.length === 0) {
            finalText = content;
            break;
        }
        if (steps >= maxSteps) {
            return failResult(base, makeFailure('AGENT_MAX_STEPS', `agent 达到最大步数 ${maxSteps} 时仍在请求工具调用`, {
                cause: 'AGENT_MAX_STEPS',
            }), {
                params: config.params,
                trace: totalTrace,
                ...(content ? { rawText: content } : {}),
                agent: { steps, toolCalls: toolCallRecords },
            });
        }
        messages = [...messages, { role: 'assistant', content, toolCalls }];
        for (const call of toolCalls) {
            if (request.ctx?.signal?.aborted) {
                return failResult(base, makeFailure('INVOCATION_FAILED', '调用已取消', { cause: 'ABORTED' }), {
                    params: config.params,
                    trace: totalTrace,
                    agent: { steps, toolCalls: toolCallRecords },
                });
            }
            if (request.ctx?.deadlineAt !== undefined && Date.now() >= request.ctx.deadlineAt) {
                return failResult(base, makeFailure('INVOCATION_FAILED', 'AI 调用超出请求时间预算', { cause: 'DEADLINE_EXCEEDED' }), {
                    params: config.params,
                    trace: totalTrace,
                    agent: { steps, toolCalls: toolCallRecords },
                });
            }
            const tool = allowedToolMap.get(call.name);
            const toolStartedAt = Date.now();
            let resultText;
            let toolOk = false;
            let toolError;
            if (!tool) {
                toolError = requiredToolNames.length > 0 && context.tools.has(call.name)
                    ? `工具「${call.name}」未在组件 requires.tools 授权`
                    : `未注册工具「${call.name}」`;
                resultText = JSON.stringify({ error: toolError });
            }
            else {
                let parsedArgs;
                let argsValid = true;
                try {
                    parsedArgs = call.arguments.trim() ? JSON.parse(call.arguments) : {};
                }
                catch {
                    argsValid = false;
                    parsedArgs = undefined;
                }
                if (!argsValid) {
                    toolError = '工具参数不是合法 JSON';
                    resultText = JSON.stringify({ error: toolError });
                }
                else {
                    const argIssues = tool.inputSchema !== undefined ? validateJsonSchema(tool.inputSchema, parsedArgs) : [];
                    if (argIssues.length > 0) {
                        toolError = `工具参数不满足 schema：${describeIssues(argIssues)}`;
                        resultText = JSON.stringify({ error: toolError, issues: argIssues });
                    }
                    else {
                        try {
                            const output = await tool.execute(parsedArgs, {
                                componentId: manifest.id,
                                logger: context.logger,
                                ...(request.ctx?.signal !== undefined ? { signal: request.ctx.signal } : {}),
                                ...(request.ctx?.meta !== undefined ? { meta: request.ctx.meta } : {}),
                            });
                            resultText = serializeToolResult(output);
                            toolOk = true;
                        }
                        catch (error) {
                            toolError = `工具执行失败：${messageOf(error)}`;
                            resultText = JSON.stringify({ error: toolError });
                        }
                    }
                }
            }
            const durationMs = Math.max(0, Date.now() - toolStartedAt);
            toolCallRecords.push({
                id: call.id,
                name: call.name,
                arguments: call.arguments,
                result: resultText,
                ok: toolOk,
                durationMs,
                ...(toolError !== undefined ? { error: toolError } : {}),
            });
            messages.push({
                role: 'tool',
                toolCallId: call.id,
                name: call.name,
                content: resultText,
            });
        }
    }
    if (totalTrace === undefined) {
        return failResult(base, makeFailure('EXECUTOR_FAILED', 'agent 未执行任何模型调用'), {
            params: config.params,
            agent: { steps, toolCalls: toolCallRecords },
        });
    }
    const agentSummary = { steps, toolCalls: toolCallRecords };
    if (config.outputFormat === 'text') {
        return validateAndHookValue({
            manifest,
            config,
            input,
            rawText: finalText,
            value: finalText,
            trace: totalTrace,
            context,
            ctx: request.ctx,
            extra: { agent: agentSummary },
            validator: request.outputValidator,
        });
    }
    const parsed = extractJson(finalText);
    if (!parsed.ok) {
        return failResult(base, makeFailure('INVALID_OUTPUT', '模型输出不是有效 JSON'), {
            params: config.params,
            trace: totalTrace,
            rawText: finalText,
            agent: agentSummary,
        });
    }
    return validateAndHookValue({
        manifest,
        config,
        input,
        rawText: finalText,
        value: parsed.value,
        trace: totalTrace,
        context,
        ctx: request.ctx,
        extra: { agent: agentSummary },
        validator: request.outputValidator,
    });
}
export function createSingleShotExecutor() {
    return {
        id: 'single-shot',
        description: '校验输入 → 渲染 prompt（支持图片附件与文本输出）→ 内核调用并校验输出 → 运行后处理 hooks',
        run: runSingleShot,
    };
}
export function createEmbedExecutor() {
    return {
        id: 'embed',
        description: '声明式向量化：输入经 schema 校验后调用内核 embed 操作并校验输出',
        run: runEmbed,
    };
}
export function createTranscribeExecutor() {
    return {
        id: 'transcribe',
        description: '声明式音频转写：输入经 schema 校验后调用内核 transcribe 操作并校验输出',
        run: runTranscribe,
    };
}
export function createImageExecutor() {
    return {
        id: 'image',
        description: '声明式图片生成：输入经 schema 校验后调用内核 image 操作并校验输出',
        run: runImage,
    };
}
export function createAgentExecutor() {
    return {
        id: 'agent',
        description: 'Agent 工具调用循环：把宿主注册的工具暴露给模型，执行工具并回填结果，直到产出最终输出',
        run: runAgent,
    };
}
//# sourceMappingURL=executor.js.map