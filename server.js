/**
 * 知界雷达（ZhiRadar）HTTP 服务入口
 * 零外部依赖 · 原生 Node 22 ESM · 兼容知乎 AiWorks 无状态部署
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLE_KBS, TOPIC_PRESETS } from './src/demo-data.js';
import { getAdapterStatus } from './src/zhihu-adapter.js';
import {
  analyzeKnowledgeBase,
  bootstrapKnowledgeBase,
  clarifyUserNeed,
  compareWithKnowledgeBase,
  discoverIncremental,
} from './src/discovery-engine.js';
import { loadObsidianNotes, saveNoteToObsidian } from './src/obsidian-loader.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

/**
 * 静默加载本地 .env.local（仅注入尚未存在的环境变量，绝不打印任何值）
 */
function loadLocalEnv() {
  const envPath = path.join(__dirname, '.env.local');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const eqIdx = line.indexOf('=');
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let aborted = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > maxBytes) {
        aborted = true;
        const err = new Error('请求体过大（上限 1MB）');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          const err = new Error('请求体需要是 JSON 对象');
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(body);
      } catch {
        const err = new Error('JSON 格式无效');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  const rel = path.relative(PUBLIC_DIR, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    });
    res.end(content);
  });
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

function checkRateLimit(rateBuckets, ip, bucket, maxPerMin) {
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  const entry = rateBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= maxPerMin) {
    return false;
  }
  entry.count += 1;
  return true;
}

export function createAppServer() {
  const rateBuckets = new Map();
  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = reqUrl.pathname;
      const isPublicMode = process.env.PUBLIC_MODE === 'true';
      const clientIp = getClientIp(req);

      if (req.method === 'GET' && pathname === '/api/status') {
        const adapter = getAdapterStatus();
        const vaultPath = (process.env.OBSIDIAN_VAULT_PATH || '').trim();
        const obsidianAvailable = !isPublicMode && Boolean(vaultPath && fs.existsSync(vaultPath));
        sendJson(res, 200, {
          ok: true,
          app: '知界雷达 · ZhiRadar',
          ...adapter,
          publicMode: isPublicMode,
          obsidianAvailable,
          sampleKbs: SAMPLE_KBS,
        });
        return;
      }

      if (pathname.startsWith('/api/obsidian/')) {
        if (isPublicMode) {
          sendJson(res, 403, { ok: false, error: '公网演示模式已隔离本地知识库' });
          return;
        }
        const vaultPath = (process.env.OBSIDIAN_VAULT_PATH || '').trim();
        if (!vaultPath || !fs.existsSync(vaultPath)) {
          sendJson(res, 404, { ok: false, error: '未配置本地 Obsidian 知识库路径' });
          return;
        }
        if (req.method === 'GET' && pathname === '/api/obsidian/notes') {
          const { totalCount, notes } = loadObsidianNotes(vaultPath, 60);
          sendJson(res, 200, { ok: true, totalCount, notes });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/obsidian/save') {
          const body = await readJsonBody(req);
          const saved = saveNoteToObsidian(vaultPath, body.note);
          sendJson(res, 200, { ok: true, ...saved });
          return;
        }
      }

      if (req.method === 'POST' && pathname === '/api/bootstrap-kb') {
        const body = await readJsonBody(req);
        const notes = bootstrapKnowledgeBase({
          goal: body.goal,
          background: body.background,
          blocker: body.blocker,
        });
        sendJson(res, 200, { ok: true, notes });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/clarify') {
        if (isPublicMode && !checkRateLimit(rateBuckets, clientIp, 'clarify', 15)) {
          sendJson(res, 429, { ok: false, error: '对话太频繁啦，请稍等 1 分钟再试' });
          return;
        }
        const body = await readJsonBody(req);
        const result = await clarifyUserNeed({
          notes: body.notes || [],
          messages: body.messages || [],
          sampleMode: body.sampleMode === true,
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/analyze-kb') {
        const body = await readJsonBody(req);
        const profile = analyzeKnowledgeBase(body.notes || []);
        sendJson(res, 200, { ok: true, profile });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/discover') {
        if (isPublicMode && !checkRateLimit(rateBuckets, clientIp, 'discover', 15)) {
          sendJson(res, 429, { ok: false, error: '请求太频繁啦，请稍等 1 分钟再试' });
          return;
        }
        const body = await readJsonBody(req);
        const preset = TOPIC_PRESETS.find((entry) => entry.id === body.samplePresetId);
        const livePreset = preset && body.livePreset === true && body.sampleMode !== true;
        const result = await discoverIncremental({
          notes: livePreset ? preset.notes : body.notes || [],
          profile: livePreset ? null : body.profile || null,
          explorationLevel: body.explorationLevel ?? 45,
          blockedTerms: body.blockedTerms || [],
          sourceFilter: body.sourceFilter || 'all',
          sampleMode: body.sampleMode === true,
          samplePresetId: preset?.id,
          searchQuery: livePreset ? preset.question : (typeof body.searchQuery === 'string' ? body.searchQuery : ''),
          aiReview: body.aiReview !== false,
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/compare') {
        if (isPublicMode && !checkRateLimit(rateBuckets, clientIp, 'compare', 8)) {
          sendJson(res, 429, { ok: false, error: '直答对照太频繁啦，请稍等 1 分钟再试' });
          return;
        }
        const body = await readJsonBody(req);
        const comparison = await compareWithKnowledgeBase({
          item: body.item,
          notes: body.notes || [],
          allowLlmEnhance: Boolean(body.allowLlmEnhance),
          sampleMode: body.sampleMode === true,
        });
        sendJson(res, 200, { ok: true, comparison });
        return;
      }

      if (req.method === 'GET') {
        serveStatic(pathname, res);
        return;
      }

      sendJson(res, 405, { ok: false, error: '不支持的请求方法' });
    } catch (err) {
      const code = Number(err.statusCode) || 400;
      sendJson(res, code, { ok: false, error: err.message || '请求处理失败' });
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  loadLocalEnv();
  const port = Number(process.env.PORT) || 3088;
  const host = process.env.HOST || '0.0.0.0';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`[ZhiRadar] 服务已启动: http://${host}:${port}`);
  });
}
