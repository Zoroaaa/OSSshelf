#!/usr/bin/env node
/**
 * socle-sync.mjs — 同步脚本引导器：从 Socle 控制台拉取官方脚本并执行
 *
 * 唯一源码在 socle 仓库 scripts/socle-sync.mjs（控制台 /socle-sync.mjs 同源托管）；
 * 本文件只解析控制台地址、下载最新脚本到临时目录并透传原参数，避免各消费方保存整份副本导致漂移。
 * 控制台地址优先级：--console > 环境变量 SOCLE_CONSOLE_URL > wrangler 配置 vars.SOCLE_CONSOLE_URL。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const SOFT = args.includes('--soft');
const FETCH_TIMEOUT_MS = 10000;

function argValue(flag) {
  const index = args.indexOf(flag);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : '';
}

/** 逐字符去掉 JSONC 注释（保留字符串内的 // 与 /*），并移除尾随逗号后按 JSON 解析 */
function parseJsonc(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      out += '\n';
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 1;
      continue;
    }
    out += char;
  }
  return JSON.parse(out.replace(/,\s*([}\]])/g, '$1'));
}

function readConsoleUrlFromWrangler(filePath) {
  if (!existsSync(filePath)) return '';
  const text = readFileSync(filePath, 'utf8');
  if (/\.toml$/i.test(filePath)) {
    const match = /^\s*SOCLE_CONSOLE_URL\s*=\s*(?:"([^"]*)"|'([^']*)')/m.exec(text);
    return (match?.[1] ?? match?.[2] ?? '').trim();
  }
  try {
    const parsed = parseJsonc(text);
    const value = parsed?.vars?.SOCLE_CONSOLE_URL;
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
}

function normalizeConsoleUrl(value) {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function resolveConsoleUrl() {
  const direct = normalizeConsoleUrl(argValue('--console') || process.env.SOCLE_CONSOLE_URL || '');
  if (direct) return direct;
  const wranglerArg = argValue('--wrangler');
  if (wranglerArg) {
    return normalizeConsoleUrl(readConsoleUrlFromWrangler(resolve(process.cwd(), wranglerArg)));
  }
  const candidates = [
    'apps/api/wrangler.jsonc',
    'apps/api/wrangler.toml',
    'wrangler.jsonc',
    'wrangler.json',
    'wrangler.toml',
  ];
  for (const candidate of candidates) {
    const fromWrangler = normalizeConsoleUrl(readConsoleUrlFromWrangler(resolve(process.cwd(), candidate)));
    if (fromWrangler) return fromWrangler;
  }
  return '';
}

function failOrSoft(message) {
  if (SOFT) {
    console.warn(`socle-sync: ${message}（--soft：跳过本次自动同步，继续使用现有 vendor）`);
    process.exit(0);
  }
  console.error(`socle-sync: ${message}`);
  process.exit(1);
}

const consoleUrl = resolveConsoleUrl();
if (!consoleUrl) {
  failOrSoft('未解析到控制台地址（--console / SOCLE_CONSOLE_URL / wrangler vars.SOCLE_CONSOLE_URL）');
}

let scriptText = '';
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
try {
  const response = await fetch(`${consoleUrl}/socle-sync.mjs`, { signal: controller.signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  scriptText = await response.text();
} catch (error) {
  failOrSoft(`拉取同步脚本失败：${error instanceof Error ? error.message : String(error)}`);
} finally {
  clearTimeout(timer);
}

const dir = mkdtempSync(join(tmpdir(), 'socle-sync-'));
const scriptPath = join(dir, 'socle-sync.mjs');
try {
  writeFileSync(scriptPath, scriptText, 'utf8');
  const forwarded = argValue('--console') ? args : [...args, '--console', consoleUrl];
  const result = spawnSync(process.execPath, [scriptPath, ...forwarded], { stdio: 'inherit', env: process.env });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
