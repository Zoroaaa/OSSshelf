#!/usr/bin/env node
/**
 * socle-sync.mjs — 从 Socle 控制台同步 @socle/* 代码包与声明式组件包 manifest
 * 用法：
 *   node scripts/socle-sync.mjs --packages core,adapters,catalog,components
 *   node scripts/socle-sync.mjs --console http://127.0.0.1:8787 --all --out vendor/socle --package-json apps/api/package.json
 *   node scripts/socle-sync.mjs --packages core,adapters,components --out vendor/socle --package-json apps/api/package.json --if-outdated --auto-install --soft
 *   node scripts/socle-sync.mjs --component-packages @socle/inkseek-ai --components-out apps/api/src/providers/inkseek-ai --check
 * 控制台地址优先级：--console > 环境变量 SOCLE_CONSOLE_URL > wrangler 配置 vars.SOCLE_CONSOLE_URL
 *   （--wrangler 指定文件；缺省自动探测 apps/api/wrangler.jsonc / apps/api/wrangler.toml / wrangler.*）
 * 自动更新标志（供客户端部署构建调用）：
 *   --if-outdated   逐包比较注册中心最新版本与本地 socle-lock.json，只有注册中心更高或有缺失时才同步（本地更高视为领先，不降级）
 *   --auto-install  同步完成后执行 pnpm install --frozen-lockfile --prefer-offline 刷新 node_modules 中的 file: 依赖
 *   --soft          读取代码包索引失败（网络 / 超时 / 控制台不可用）时只告警退出 0，保留现有 vendor 不阻塞部署
 * 约束：零依赖；代码包校验 sha512；组件包只读注册中心公开接口（含 --check 漂移校验，不写文件）；
 * 只写入 out / components-out 目录；不调用 npm / .npmrc，也不需要注册中心写入密钥（分发口公开只读）
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';

let SOFT = false;
const FETCH_TIMEOUT_MS = 10000;

const BUILTIN_SHORT_NAMES = [
  'spec',
  'core',
  'adapters',
  'catalog',
  'components',
  'client-sdk',
  'loader',
  'server',
  'registry',
  'cli',
];

function parseArgs(argv) {
  const args = {
    console: process.env.SOCLE_CONSOLE_URL ?? '',
    wrangler: '',
    packages: '',
    out: 'vendor/socle',
    packageJson: '',
    componentPackages: '',
    componentsOut: '',
    check: false,
    all: false,
    clean: false,
    ifOutdated: false,
    autoInstall: false,
    soft: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--console' && next) {
      args.console = next;
      i += 1;
    } else if (arg === '--wrangler' && next) {
      args.wrangler = next;
      i += 1;
    } else if (arg === '--packages' && next) {
      args.packages = next;
      i += 1;
    } else if (arg === '--out' && next) {
      args.out = next;
      i += 1;
    } else if (arg === '--package-json' && next) {
      args.packageJson = next;
      i += 1;
    } else if (arg === '--component-packages' && next) {
      args.componentPackages = next;
      i += 1;
    } else if (arg === '--components-out' && next) {
      args.componentsOut = next;
      i += 1;
    } else if (arg === '--check') {
      args.check = true;
    } else if (arg === '--all') {
      args.all = true;
    } else if (arg === '--clean') {
      args.clean = true;
    } else if (arg === '--if-outdated') {
      args.ifOutdated = true;
    } else if (arg === '--auto-install') {
      args.autoInstall = true;
    } else if (arg === '--soft') {
      args.soft = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法：',
          '  代码包：node scripts/socle-sync.mjs [--console <url>] (--packages core,adapters,... | --all) [--out vendor/socle] [--package-json apps/api/package.json] [--clean]',
          '  自动更新：在上述命令追加 [--if-outdated] [--auto-install] [--soft]（供客户端部署构建自动检查并跟随最新代码包）',
          '  组件包：node scripts/socle-sync.mjs [--console <url>] --component-packages @socle/<name>[,<name>] --components-out <dir> [--check]',
          '控制台地址优先级：--console > 环境变量 SOCLE_CONSOLE_URL > wrangler 配置 vars.SOCLE_CONSOLE_URL（--wrangler <file> 指定，缺省自动探测）',
        ].join('\n')
      );
      process.exit(0);
    }
  }
  return args;
}

function fail(message) {
  console.error(`socle-sync: ${message}`);
  process.exit(1);
}

/** 自动部署模式下索引读取失败只告警跳过，保留现有 vendor 继续构建 */
function softOrFail(message) {
  if (SOFT) {
    console.warn(`socle-sync: ${message}（--soft：跳过本次自动同步，继续使用现有 vendor）`);
    process.exit(0);
  }
  fail(message);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error(`请求超时（${timeoutMs}ms）`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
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

/** 读取 wrangler 配置的 vars.SOCLE_CONSOLE_URL（.jsonc / .json / .toml） */
function readConsoleUrlFromWrangler(filePath) {
  if (!existsSync(filePath)) return '';
  const text = readFileSync(filePath, 'utf8');
  if (/\.toml$/i.test(filePath)) {
    const match = /^\s*SOCLE_CONSOLE_URL\s*=\s*(?:"([^"]*)"|'([^']*)')/m.exec(text);
    return (match?.[1] ?? match?.[2] ?? '').trim();
  }
  let parsed;
  try {
    parsed = parseJsonc(text);
  } catch (error) {
    fail(`解析 ${filePath} 失败：${error instanceof Error ? error.message : String(error)}`);
  }
  const value = parsed?.vars?.SOCLE_CONSOLE_URL;
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeConsoleUrl(value) {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/**
 * 解析控制台地址：--console / 环境变量 SOCLE_CONSOLE_URL 优先；
 * 否则读 --wrangler 指定文件或自动探测的 wrangler 配置 vars.SOCLE_CONSOLE_URL。
 */
function resolveConsoleUrl(args) {
  const direct = normalizeConsoleUrl(args.console);
  if (direct) return direct;
  if (args.wrangler) {
    return normalizeConsoleUrl(readConsoleUrlFromWrangler(resolve(process.cwd(), args.wrangler)));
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

function parseSemver(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value ?? '');
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? '',
  };
}

function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return String(a).localeCompare(String(b));
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;
  if (left.prerelease === right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  return left.prerelease.localeCompare(right.prerelease);
}

function shortNameOf(name) {
  const slash = name.lastIndexOf('/');
  return slash === -1 ? name : name.slice(slash + 1);
}

function normalizeRequestedName(value) {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('@')) return trimmed;
  if (trimmed.includes('/')) return `@${trimmed}`;
  return `@socle/${trimmed}`;
}

function hashHex(algo, buffer) {
  return createHash(algo).update(buffer).digest('hex');
}

function hashBase64(algo, buffer) {
  return createHash(algo).update(buffer).digest('base64');
}

/** 解析 tar buffer，返回 { path, data } 列表；拒绝绝对路径与 .. 路径段 */
function parseTar(buffer) {
  const entries = [];
  let offset = 0;
  const decoder = new TextDecoder();
  const readString = (block, start, length) => {
    let end = start;
    while (end < start + length && block[end] !== 0) end += 1;
    return decoder.decode(block.subarray(start, end));
  };
  while (offset + 512 <= buffer.length) {
    const block = buffer.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (block[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;
    const name = readString(block, 0, 100).replace(/^\.\//, '');
    const prefix = readString(block, 345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const sizeText = readString(block, 124, 12).trim();
    const size = sizeText ? Number.parseInt(sizeText, 8) : 0;
    if (!Number.isFinite(size) || size < 0) fail(`tar 条目大小无效：${fullName}`);
    const typeFlag = block[156] ?? 0;
    const isFile = typeFlag === 0 || typeFlag === 0x30;
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > buffer.length) fail(`tar 条目被截断：${fullName}`);
    if (isFile && fullName.startsWith('package/')) {
      const rel = fullName.slice('package/'.length);
      const segments = rel.split('/');
      if (!rel || rel.startsWith('/') || segments.some(segment => !segment || segment === '..' || segment === '.')) {
        fail(`tar 包含不安全的路径：${fullName}`);
      }
      entries.push({ path: rel, data: buffer.subarray(dataStart, dataEnd) });
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/** 递归按 key 排序序列化：比较本地与注册中心 manifest 时忽略 key 顺序与格式空白 */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function manifestBaseName(path) {
  const segments = String(path).split('/');
  return segments[segments.length - 1] ?? '';
}

async function fetchRegistryJson(url, label) {
  let response;
  try {
    response = await fetchWithTimeout(url, { headers: { accept: 'application/json' } });
  } catch (error) {
    fail(`无法连接控制台 ${url}：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) fail(`${label}失败（HTTP ${response.status}）`);
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    fail(`${label}返回非 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!payload || payload.ok !== true || payload.data === undefined) fail(`${label}返回格式无效`);
  return payload.data;
}

/**
 * 从注册中心同步 / 校验声明式组件包 manifest：
 * 每个组件写成 <components-out>/<文件名>.json；--check 只比对（缺文件、内容漂移、多余文件均失败）。
 */
async function syncComponentPackages(args, consoleUrl) {
  if (!args.componentsOut) fail('缺少 --components-out <目录>（与 --component-packages 配套使用）');
  const names = args.componentPackages.split(',').map(normalizeRequestedName).filter(Boolean);
  if (names.length === 0) fail('--component-packages 不能为空');
  const outDir = resolve(process.cwd(), args.componentsOut);
  let drift = false;

  for (const name of names) {
    const encoded = encodeURIComponent(name);
    const summary = await fetchRegistryJson(
      `${consoleUrl}/registry/v1/packages/${encoded}`,
      `读取组件包 ${name} `
    );
    const version = summary.latestCompatible ?? summary.latest;
    if (!version) fail(`组件包 ${name} 没有可用版本`);
    const record = await fetchRegistryJson(
      `${consoleUrl}/registry/v1/packages/${encoded}/${encodeURIComponent(version)}`,
      `读取组件包 ${name}@${version} `
    );
    if (!Array.isArray(record.manifests)) fail(`组件包 ${name}@${version} 的 manifests 格式无效`);
    const remoteFiles = new Map();
    for (const entry of record.manifests) {
      const base = manifestBaseName(entry?.path);
      if (!base || !base.endsWith('.json') || base.includes('..') || base.includes('/') || base.includes('\\')) {
        fail(`组件包 ${name}@${version} 的 manifest 路径无效：${entry?.path}`);
      }
      if (remoteFiles.has(base)) fail(`组件包 ${name}@${version} 存在重名 manifest：${base}`);
      remoteFiles.set(base, entry.manifest);
    }
    if (remoteFiles.size === 0) fail(`组件包 ${name}@${version} 没有声明任何 manifest`);

    if (!args.check) mkdirSync(outDir, { recursive: true });
    for (const [base, manifest] of remoteFiles) {
      const target = join(outDir, base);
      if (args.check) {
        if (!existsSync(target)) {
          console.error(`missing ${relative(process.cwd(), target)}（${name}@${version}）`);
          drift = true;
          continue;
        }
        let local;
        try {
          local = JSON.parse(readFileSync(target, 'utf8'));
        } catch {
          console.error(`invalid JSON ${relative(process.cwd(), target)}`);
          drift = true;
          continue;
        }
        if (stableStringify(local) !== stableStringify(manifest)) {
          console.error(`differs ${relative(process.cwd(), target)}（${name}@${version}）`);
          drift = true;
        }
      } else {
        writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`);
      }
    }
    if (args.check && existsSync(outDir)) {
      for (const file of readdirSync(outDir).filter(item => item.endsWith('.json'))) {
        if (!remoteFiles.has(file)) {
          console.error(`extra ${relative(process.cwd(), join(outDir, file))}（不在 ${name}@${version}）`);
          drift = true;
        }
      }
    }
    console.log(
      `${args.check ? 'checked' : 'synced'} ${name}@${version} -> ${relative(process.cwd(), outDir)} (${remoteFiles.size} manifests)`
    );
  }

  if (args.check) {
    if (drift) fail('声明式组件 manifest 与注册中心不一致');
    console.log('ok：声明式组件 manifest 与注册中心一致');
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  SOFT = args.soft;
  const consoleUrl = resolveConsoleUrl(args).replace(/\/+$/, '');
  if (!consoleUrl) {
    softOrFail(
      '缺少控制台地址：传 --console <url>、设置 SOCLE_CONSOLE_URL，或在 wrangler 配置的 vars.SOCLE_CONSOLE_URL 中配置'
    );
  }

  if (args.componentPackages) {
    await syncComponentPackages(args, consoleUrl);
    return;
  }

  const outDir = resolve(process.cwd(), args.out);

  let indexResponse;
  try {
    indexResponse = await fetchWithTimeout(`${consoleUrl}/registry/code-packages/index.json`, {
      headers: { accept: 'application/json' },
    });
  } catch (error) {
    softOrFail(`无法连接控制台 ${consoleUrl}：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!indexResponse.ok) softOrFail(`读取代码包索引失败（HTTP ${indexResponse.status}）`);
  let payload;
  try {
    payload = await indexResponse.json();
  } catch (error) {
    softOrFail(`解析代码包索引失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!payload || payload.ok !== true || !payload.data || !Array.isArray(payload.data.packages)) {
    softOrFail('控制台返回的代码包索引格式无效');
  }
  const available = payload.data.packages;

  const requested = args.all
    ? BUILTIN_SHORT_NAMES.map(name => `@socle/${name}`)
    : args.packages.split(',').map(normalizeRequestedName).filter(Boolean);
  if (requested.length === 0) fail('请用 --packages 指定包（如 core,adapters）或 --all');

  const selected = new Map();
  const queue = [...requested];
  while (queue.length > 0) {
    const name = queue.shift();
    if (selected.has(name)) continue;
    const candidates = available
      .filter(item => item.name === name)
      .sort((a, b) => compareSemver(a.version, b.version));
    const latest = candidates[candidates.length - 1];
    if (!latest) {
      const reason = args.all ? '控制台尚未发布该包的任何启用版本' : `控制台没有可用的 ${name} 版本`;
      softOrFail(reason);
    }
    selected.set(name, latest);
    for (const dep of latest.dependencies ?? []) {
      if (dep.startsWith('@socle/') && !selected.has(dep)) queue.push(dep);
    }
  }

  if (args.ifOutdated) {
    const lockPath = join(outDir, 'socle-lock.json');
    let localLock = null;
    try {
      localLock = JSON.parse(readFileSync(lockPath, 'utf8'));
    } catch {
      localLock = null;
    }
    const outdated = [];
    for (const [name, entry] of selected) {
      const localVersion = localLock?.packages?.[name]?.version;
      const localDir = join(outDir, shortNameOf(name));
      if (typeof localVersion !== 'string' || !existsSync(localDir)) {
        outdated.push(`${name}@${entry.version}`);
        continue;
      }
      if (compareSemver(entry.version, localVersion) > 0) {
        outdated.push(`${name}@${entry.version}（本地 ${localVersion}）`);
      }
    }
    if (outdated.length === 0) {
      console.log(`socle-sync: 代码包已是最新（${selected.size} 个），跳过同步`);
      return;
    }
    console.log(`socle-sync: 检测到代码包更新：${outdated.join('、')}`);
  }

  // 先完整下载并校验全部 tarball，再替换本地目录，避免中途失败留下半更新 vendor
  const downloaded = [];
  for (const [name, entry] of [...selected.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const downloadUrl = new URL(entry.downloadPath, `${consoleUrl}/`).toString();
    let response;
    try {
      response = await fetchWithTimeout(downloadUrl, {}, 30000);
    } catch (error) {
      softOrFail(`下载 ${name}@${entry.version} 失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) softOrFail(`下载 ${name}@${entry.version} 失败（HTTP ${response.status}）`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const sha1 = hashHex('sha1', bytes);
    const sha512 = hashHex('sha512', bytes);
    const sha512Base64 = hashBase64('sha512', bytes);
    if (sha1 !== entry.sha1 || sha512Base64 !== entry.sha512) {
      softOrFail(`${name}@${entry.version} 校验失败：tarball 哈希与索引不一致`);
    }
    let tar;
    try {
      tar = gunzipSync(bytes);
    } catch (error) {
      softOrFail(`解压 ${name}@${entry.version} 失败：${error instanceof Error ? error.message : String(error)}`);
    }
    downloaded.push({ name, entry, sha1, sha512, files: parseTar(tar) });
  }

  if (args.clean && existsSync(outDir)) {
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });

  const lock = {
    console: consoleUrl,
    packages: {},
  };

  for (const { name, entry, sha1, sha512, files } of downloaded) {
    const shortName = shortNameOf(name);
    const targetDir = join(outDir, shortName);
    const stagingDir = join(outDir, `.staging-${shortName}-${process.pid}-${Date.now()}`);
    const backupDir = join(outDir, `.backup-${shortName}-${process.pid}-${Date.now()}`);
    rmSync(stagingDir, { recursive: true, force: true });
    mkdirSync(stagingDir, { recursive: true });
    try {
      for (const file of files) {
        if (file.path === 'package.json') {
          const packageJson = JSON.parse(file.data.toString('utf8'));
          if (packageJson.dependencies && typeof packageJson.dependencies === 'object') {
            for (const dep of Object.keys(packageJson.dependencies)) {
              if (dep.startsWith('@socle/')) {
                packageJson.dependencies[dep] = `file:../${shortNameOf(dep)}`;
              }
            }
          }
          writeFileSync(join(stagingDir, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`);
        } else {
          const targetFile = join(stagingDir, file.path);
          const normalized = normalize(targetFile);
          if (!normalized.startsWith(normalize(stagingDir))) fail(`非法文件路径：${file.path}`);
          mkdirSync(dirname(normalized), { recursive: true });
          writeFileSync(normalized, file.data);
        }
      }
      // 先解包至临时目录再原子切换，避免写入中断破坏现有 vendor 目录
      const hadTarget = existsSync(targetDir);
      if (hadTarget) renameSync(targetDir, backupDir);
      try {
        renameSync(stagingDir, targetDir);
      } catch (swapError) {
        if (hadTarget && existsSync(backupDir)) renameSync(backupDir, targetDir);
        throw swapError;
      }
      if (hadTarget && existsSync(backupDir)) rmSync(backupDir, { recursive: true, force: true });
    } catch (error) {
      rmSync(stagingDir, { recursive: true, force: true });
      throw error;
    }
    lock.packages[name] = {
      version: entry.version,
      sha1,
      sha512,
      dir: shortName,
    };
    console.log(`synced ${name}@${entry.version} -> ${relative(process.cwd(), targetDir)}`);
  }
  writeFileSync(join(outDir, 'socle-lock.json'), `${JSON.stringify(lock, null, 2)}\n`);

  if (args.packageJson) {
    const packageJsonPath = resolve(process.cwd(), args.packageJson);
    if (!existsSync(packageJsonPath)) fail(`找不到 package.json：${packageJsonPath}`);
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    packageJson.dependencies = packageJson.dependencies ?? {};
    for (const name of selected.keys()) {
      const targetDir = join(outDir, shortNameOf(name));
      let rel = relative(dirname(packageJsonPath), targetDir).replace(/\\/g, '/');
      if (!rel.startsWith('.')) rel = `./${rel}`;
      packageJson.dependencies[name] = `file:${rel}`;
    }
    writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
    console.log(`updated ${relative(process.cwd(), packageJsonPath)} dependencies -> file:${relative(process.cwd(), outDir).replace(/\\/g, '/')}/*`);
  }
  if (args.autoInstall) {
    const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
    const spawnOpts = { cwd: process.cwd(), encoding: 'utf8', shell: process.platform === 'win32' };
    console.log('socle-sync: 刷新本地依赖（pnpm install --frozen-lockfile --prefer-offline）');
    let install = spawnSync(pnpmCmd, ['install', '--frozen-lockfile', '--prefer-offline'], spawnOpts);
    if (install.status !== 0) {
      // 代码包版本或内部依赖变更时 lockfile 需要同步刷新，回退一次普通安装
      console.warn('socle-sync: --frozen-lockfile 安装未通过，尝试 pnpm install --prefer-offline 刷新 lockfile');
      install = spawnSync(pnpmCmd, ['install', '--prefer-offline'], spawnOpts);
    }
    if (install.status !== 0) {
      fail(`刷新依赖失败：${(install.stderr || install.stdout || '').trim()}`);
    }
  }
  console.log(
    `done：${selected.size} 个代码包已同步到 ${relative(process.cwd(), outDir) || '.'}；${
      args.autoInstall ? '依赖已刷新' : '随后执行 pnpm install'
    }`
  );
}

main().catch(error => {
  fail(error instanceof Error ? error.stack ?? error.message : String(error));
});
