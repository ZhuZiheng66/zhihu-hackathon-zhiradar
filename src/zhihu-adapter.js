/**
 * 知乎黑客松 S3 开放能力适配器（已对齐知乎开放平台官方 HTTP API 契约）
 * 统一封装 4 个核心能力：知乎搜索、全网搜索、知乎热榜（含 5 分钟缓存）、直答 Agent。
 * 未配置 ZHIHU_ACCESS_SECRET 时自动运行在「演示沙盒模式」；配置后无缝走真实接口并保留自动降级保护。
 */

import { DEMO_CANDIDATES } from './demo-data.js';

const DEFAULT_BASE_URL = 'https://developer.zhihu.com';
const HOT_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_TIMEOUT_MS = 7500;
const ZHIDA_TIMEOUT_MS = 15000;
let hotCache = { key: '', expiresAt: 0, items: null };

function getZhihuConfig() {
  const apiKey = (process.env.ZHIHU_ACCESS_SECRET || process.env.ZHIHU_API_KEY || '').trim();
  const baseUrl = (process.env.ZHIHU_API_BASE || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const zhidaModel = (process.env.ZHIHU_ZHIDA_MODEL || 'zhida-fast-1p5').trim();
  return { baseUrl, apiKey, zhidaModel };
}

export function getAdapterStatus() {
  const { apiKey } = getZhihuConfig();
  const isLive = Boolean(apiKey);
  return {
    mode: isLive ? 'live' : 'demo',
    capabilities: [
      { id: 'zhihu_search', name: '知乎搜索', quota: '5000次/天', ready: isLive },
      { id: 'web_search', name: '全网搜索', quota: '5000次/天', ready: isLive },
      { id: 'zhihu_hot', name: '知乎热榜', quota: '100次/天', ready: isLive },
      { id: 'zhida_agent', name: '直答 Agent', quota: '100次/天', ready: isLive },
    ],
  };
}

function buildAuthHeaders(apiKey) {
  return {
    Authorization: `Bearer ${apiKey}`,
    'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
    'Content-Type': 'application/json',
  };
}

export function stripHighlightTags(text) {
  if (!text) return '';
  const cleaned = String(text)
    .replace(/<\/?em>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 240 ? `${cleaned.slice(0, 239)}…` : cleaned;
}

export function mapAuthorityLevel(level) {
  switch (String(level || '').trim()) {
    case '4':
      return 0.98;
    case '3':
      return 0.9;
    case '2':
      return 0.78;
    case '1':
      return 0.65;
    default:
      return 0.85;
  }
}

function formatEditTime(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const date = new Date(n >= 1e12 ? n : n * 1000);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

export function mapSearchItem(raw, sourceType) {
  const summary = stripHighlightTags(raw?.ContentText || '');
  const firstComment = Array.isArray(raw?.CommentInfoList) ? raw.CommentInfoList[0]?.Content : '';
  const cleanComment = stripHighlightTags(firstComment || '');
  const isZhihu = sourceType === 'zhihu_search';

  return {
    id: `${sourceType}-${raw?.ContentID || Math.random().toString(36).slice(2, 10)}`,
    sourceType,
    sourceLabel: isZhihu ? '知乎高赞回答' : '全网前沿',
    title: stripHighlightTags(raw?.Title || '未命名内容'),
    author: raw?.AuthorName || (isZhihu ? '知乎用户' : '全网来源'),
    url: raw?.Url || '',
    summary: summary || '暂无摘要',
    keyPoint: summary.slice(0, 100),
    counterView: cleanComment ? `社区评论区补充视角：${cleanComment}` : '',
    keywords: [],
    metrics: {
      likes: Number(raw?.VoteUpCount) || 0,
      comments: Number(raw?.CommentCount) || 0,
      authority: mapAuthorityLevel(raw?.AuthorityLevel),
    },
    publishedAt: formatEditTime(raw?.EditTime),
  };
}

export function mapHotItem(raw, idx = 0) {
  const summary = stripHighlightTags(raw?.Summary || '');
  return {
    id: `zhihu_hot-${idx}-${encodeURIComponent(String(raw?.Title || '').toWellFormed()).slice(0, 18)}`,
    sourceType: 'zhihu_hot',
    sourceLabel: '知乎热榜',
    title: stripHighlightTags(raw?.Title || '热榜议题'),
    author: `知乎热榜 #${idx + 1}`,
    url: raw?.Url || 'https://www.zhihu.com/hot',
    summary: summary || '知乎实时热榜议题，点击直答可与你的知识库做观点碰撞。',
    keyPoint: summary.slice(0, 100),
    counterView: '',
    keywords: [],
    metrics: {
      likes: Math.max(500, 5000 - idx * 250),
      comments: 0,
      authority: 0.9,
    },
    publishedAt: new Date().toISOString().slice(0, 10),
  };
}

async function fetchJson(url, options, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal });
    if (!res.ok) return { reason: 'upstream_error' };
    return { json: await res.json(), reason: null };
  } catch (err) {
    if (signal.aborted) return { reason: 'timeout' };
    return { reason: err instanceof SyntaxError ? 'invalid_response' : 'upstream_error' };
  }
}

function sourceFailure(capability, reason) {
  // 仅记录能力名称与固定原因，不记录查询、笔记或上游响应正文。
  if (reason !== 'sample_mode' && reason !== 'not_configured') {
    console.warn(`[zhihu-adapter] ${capability}: ${reason}，切换本地回退`);
  }
  return { mode: 'demo', reason };
}

async function fetchZhihuItems(endpoint, params, count, mapItem, sampleMode) {
  if (sampleMode) return sourceFailure(endpoint, 'sample_mode');
  const { baseUrl, apiKey } = getZhihuConfig();
  if (!apiKey) return sourceFailure(endpoint, 'not_configured');

  const { json, reason } = await fetchJson(`${baseUrl}${endpoint}?${params}`, {
    method: 'GET',
    headers: buildAuthHeaders(apiKey),
  }, SEARCH_TIMEOUT_MS);
  if (reason) return sourceFailure(endpoint, reason);
  if (typeof json?.Code !== 'number') return sourceFailure(endpoint, 'invalid_response');
  if (json.Code !== 0) return sourceFailure(endpoint, 'upstream_error');

  const rawItems = json.Data?.Items;
  if (!Array.isArray(rawItems)) return sourceFailure(endpoint, 'invalid_response');
  const items = rawItems
    .filter((raw) => typeof raw?.Title === 'string' && raw.Title.trim())
    .slice(0, count)
    .map(mapItem);
  if (rawItems.length && !items.length) return sourceFailure(endpoint, 'invalid_response');
  // 接口成功但没有结果时保留空列表，不补演示卡片。
  return { mode: 'live', items, reason: null };
}

function scoreLocalMatch(item, queryTerms) {
  if (!queryTerms.length) return 1;
  const haystack = `${item.title} ${item.summary} ${item.keyPoint} ${item.keywords.join(' ')}`.toLowerCase();
  let hits = 0;
  for (const term of queryTerms) {
    const clean = term.trim().toLowerCase();
    if (!clean) continue;
    if (haystack.includes(clean)) hits += 2;
    else {
      for (const piece of clean.split(/[\s+/·,，]+/).filter((x) => x.length >= 2)) {
        if (haystack.includes(piece)) hits += 1;
      }
    }
  }
  return hits;
}

function normalizeTerms(query) {
  if (!query) return [];
  return String(query)
    .split(/[\s,，;；|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

/**
 * 1. 知乎搜索（GET /api/v1/content/zhihu_search，5000次/天）
 */
export async function searchZhihu(query, limit = 10, { sampleMode = false } = {}) {
  const count = Math.max(1, Math.min(10, Number(limit) || 10));
  const safeQuery = String(query || '').trim() || 'AI 知识库';
  const params = new URLSearchParams({ Query: safeQuery, Count: String(count) });
  const result = await fetchZhihuItems('/api/v1/content/zhihu_search', params, count,
    (raw) => mapSearchItem(raw, 'zhihu_search'), sampleMode);
  if (result.mode === 'live') return result;

  const terms = normalizeTerms(safeQuery);
  const pool = DEMO_CANDIDATES.filter((c) => c.sourceType === 'zhihu_search')
    .map((c) => ({ item: c, score: scoreLocalMatch(c, terms) }))
    .sort((a, b) => b.score - a.score || b.item.metrics.likes - a.item.metrics.likes)
    .slice(0, count)
    .map((x) => x.item);

  return { ...result, items: pool };
}

/**
 * 2. 全网搜索（GET /api/v1/content/global_search，5000次/天）
 */
export async function searchWeb(query, limit = 10, { sampleMode = false } = {}) {
  const count = Math.max(1, Math.min(20, Number(limit) || 10));
  const safeQuery = String(query || '').trim() || 'AI Agent 前沿';
  const params = new URLSearchParams({
    Query: safeQuery,
    Count: String(count),
    SearchDB: 'realtime',
  });
  const result = await fetchZhihuItems('/api/v1/content/global_search', params, count,
    (raw) => mapSearchItem(raw, 'web_search'), sampleMode);
  if (result.mode === 'live') return result;

  const terms = normalizeTerms(safeQuery);
  const pool = DEMO_CANDIDATES.filter((c) => c.sourceType === 'web_search')
    .map((c) => ({ item: c, score: scoreLocalMatch(c, terms) }))
    .sort((a, b) => b.score - a.score || b.item.metrics.authority - a.item.metrics.authority)
    .slice(0, count)
    .map((x) => x.item);

  return { ...result, items: pool };
}

/**
 * 3. 知乎热榜（GET /api/v1/content/hot_list，100次/天，内置 5 分钟缓存）
 */
export async function getZhihuHot(limit = 20, { sampleMode = false } = {}) {
  const safeLimit = Math.max(1, Math.min(30, Number(limit) || 20));
  const { baseUrl, apiKey } = getZhihuConfig();
  let reason = sampleMode ? 'sample_mode' : 'not_configured';

  if (!sampleMode && apiKey) {
    const cacheKey = `${baseUrl}:${safeLimit}`;
    if (hotCache.items && hotCache.key === cacheKey && Date.now() < hotCache.expiresAt) {
      return { mode: 'live', items: hotCache.items, reason: null };
    }
    const params = new URLSearchParams({ Limit: String(safeLimit) });
    const result = await fetchZhihuItems('/api/v1/content/hot_list', params, safeLimit, mapHotItem, false);
    if (result.mode === 'live') {
      hotCache = { key: cacheKey, expiresAt: Date.now() + HOT_CACHE_TTL_MS, items: result.items };
      return result;
    }
    reason = result.reason;
  }

  const pool = DEMO_CANDIDATES.filter((c) => c.sourceType === 'zhihu_hot')
    .sort((a, b) => b.metrics.likes - a.metrics.likes)
    .slice(0, safeLimit);

  return { mode: 'demo', items: pool, reason };
}

/**
 * 4. 直答 Agent 对照拆解（POST /v1/chat/completions，100次/天）
 */
export async function askZhidaCompare(item, relatedNote, { sampleMode = false } = {}) {
  const { baseUrl, apiKey, zhidaModel } = getZhihuConfig();
  const anchorNoteTitle = relatedNote ? relatedNote.title : '暂无直接命中笔记（跨界探索）';
  const source = `${item.sourceLabel || '内容条目'}${item.author ? ` · ${item.author}` : ''}`;
  let fallbackReason = sampleMode ? 'sample_mode' : 'not_configured';
  if (!sampleMode && apiKey) {
    const noteContext = relatedNote
      ? `用户已有笔记：《${relatedNote.title}》\n${String(relatedNote.content || '').slice(0, 600)}`
      : '用户当前暂无直接命中笔记，请站在个人知识库拓展视角拆解。';

    const { json, reason } = await fetchJson(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: buildAuthHeaders(apiKey),
      body: JSON.stringify({
        model: zhidaModel,
        stream: false,
        messages: [
          {
            role: 'system',
            content:
              '你是知乎直答观点对照助手。请严格输出纯 JSON（不要加 markdown 代码块），包含四个中文字段：consensus（与用户已有认知的共识）、conflict（冲突视角或边界提醒）、blindSpotFilled（替用户补齐的盲区）、nextAction（下一步建议）。每段 40-100 字，简洁犀利。',
          },
          {
            role: 'user',
            content: `${noteContext}\n\n新发现内容：《${item.title}》\n来源：${source}\n摘要：${item.summary || ''}`,
          },
        ],
      }),
    }, ZHIDA_TIMEOUT_MS);

    const fields = parseZhidaFields(json?.choices?.[0]?.message?.content);
    if (fields) {
      return {
        mode: 'live',
        fallbackReason: null,
        anchorNoteTitle,
        ...fields,
        traceableSource: `${source}（知乎直答 ${zhidaModel} 实时分析）`,
      };
    }
    fallbackReason = reason || 'invalid_response';
    sourceFailure('zhida_agent', fallbackReason);
  }

  const fallback = {
    mode: 'demo',
    fallbackReason,
    anchorNoteTitle,
    blindSpotFilled: item.keyPoint || item.summary || item.title,
    traceableSource: `${source}（本地规则对照，非知乎直答）`,
  };
  if (!relatedNote) {
    return {
      ...fallback,
      consensus: '当前知识库暂无与该条目直接重合的笔记。本地规则仅整理该内容的要点，未作语义推演。',
      conflict: item.counterView || '请结合你自己的实际场景判断其边界条件与适用范围。',
      nextAction: '如果你对这个方向感兴趣，可点击「收入知识库」，它会成为后续推荐的新锚点。',
    };
  }

  const noteTitle = relatedNote.title;
  const noteSnippet = relatedNote.content
    ? relatedNote.content.slice(0, 68) + (relatedNote.content.length > 68 ? '…' : '')
    : '你当前关注的知识主题';

  return {
    ...fallback,
    consensus: `本地规则对照：该条目与笔记《${noteTitle}》（「${noteSnippet}」）有关键词重合，可一起阅读。`,
    conflict: item.counterView || '未提供明确反方观点。建议结合你的实际场景验证适用边界。',
    nextAction: (item.sourceType === 'editorial' && item.nextAction) || `如果「${String(item.keyPoint || item.title).slice(0, 26)}」值得跟进，可点击「收入知识库」留作后续检索依据。`,
  };
}

export function parseZhidaFields(content) {
  if (typeof content !== 'string') return null;
  const raw = content.trim();
  if (!raw) return null;

  const keys = ['consensus', 'conflict', 'blindSpotFilled', 'nextAction'];
  const tryParseObj = (text) => {
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object') return null;
      const picked = Object.fromEntries(
        keys.map((k) => [k, typeof parsed[k] === 'string' ? parsed[k].trim() : '']),
      );
      if (picked.consensus || picked.blindSpotFilled) {
        return {
          consensus: picked.consensus || '该内容与你的当前知识方向处于同一议题域。',
          conflict: picked.conflict || '请注意实际落地时的边界条件与适用前提。',
          blindSpotFilled: picked.blindSpotFilled || picked.consensus || '已结合知乎讨论提炼核心增量。',
          nextAction: picked.nextAction || '如果这条观点有启发，可点击「收入知识库」沉淀。',
        };
      }
      return null;
    } catch {
      return null;
    }
  };

  // 1. 直接解析或去代码块解析
  const stripped = raw.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
  const direct = tryParseObj(stripped);
  if (direct) return direct;

  // 2. 从混杂文本中提取第一个 JSON 对象块
  const jsonMatch = stripped.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    const extracted = tryParseObj(jsonMatch[0]);
    if (extracted) return extracted;
  }

  // 3. 自然语言 / Markdown 兜底解析：按大标题分节（避免把小标题和正文拆错位）
  if (stripped.length >= 24) {
    const cleanText = stripped.replace(/[#*`>]/g, '').replace(/\n{3,}/g, '\n\n').trim();
    const sections = cleanText
      .split(/\n(?=(?:[一二三四五六七八九十]+、|[1-4][.、]\s*|【))/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 8);

    if (sections.length >= 3) {
      return {
        consensus: sections[0],
        conflict: sections[1],
        blindSpotFilled: sections[2],
        nextAction: sections.slice(3).join('\n') || '如果这条观点有启发，可点击「收入知识库」沉淀。',
      };
    }

    return {
      consensus: '知乎直答已结合你的笔记完成实时分析（详见下方综合拆解）。',
      conflict: '直答提醒：落地时需结合自身场景验证边界条件与真实成本。',
      blindSpotFilled: cleanText.slice(0, 420),
      nextAction: '如果这条分析对你有启发，可点击「收入知识库」沉淀。',
    };
  }

  return null;
}

let dailyLlmCounter = { date: '', count: 0 };

function consumePublicDailyLlmBudget() {
  if (process.env.PUBLIC_MODE !== 'true') return true;
  const limit = Math.max(1, Number(process.env.LLM_DAILY_LIMIT) || 120);
  const today = new Date().toISOString().slice(0, 10);
  if (dailyLlmCounter.date !== today) {
    dailyLlmCounter = { date: today, count: 0 };
  }
  if (dailyLlmCounter.count >= limit) {
    return false;
  }
  dailyLlmCounter.count += 1;
  return true;
}

/**
 * 统一轻量 AI 文本调用（主通道 -> 备用 DeepSeek 通道 -> 知乎直答兜底，含公网每日全局封顶）
 */
export async function callAiText({
  systemPrompt,
  userPrompt,
  timeoutMs = 12000,
  sampleMode = false,
} = {}) {
  if (sampleMode) {
    return { ok: false, reason: 'sample_mode', text: '' };
  }

  const channels = [];
  const primaryBase = (process.env.LLM_API_BASE || '').replace(/\/+$/, '');
  const primaryKey = (process.env.LLM_API_KEY || '').trim();
  const primaryModel = (process.env.LLM_MODEL || 'gpt-4o-mini').trim();
  if (primaryBase && primaryKey) {
    channels.push({ base: primaryBase, key: primaryKey, model: primaryModel });
  }

  const fbBase = (process.env.LLM_FALLBACK_API_BASE || '').replace(/\/+$/, '');
  const fbKey = (process.env.LLM_FALLBACK_API_KEY || '').trim();
  const fbModel = (process.env.LLM_FALLBACK_MODEL || 'deepseek-chat').trim();
  if (fbBase && fbKey) {
    channels.push({ base: fbBase, key: fbKey, model: fbModel });
  }

  if (channels.length > 0) {
    if (!consumePublicDailyLlmBudget()) {
      return { ok: false, reason: 'daily_limit', text: '' };
    }
    let lastReason = 'upstream_error';
    for (const ch of channels) {
      const { json, reason } = await fetchJson(
        `${ch.base}/chat/completions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ch.key}`,
          },
          body: JSON.stringify({
            model: ch.model,
            temperature: 0.3,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
          }),
        },
        timeoutMs,
      );
      const text = json?.choices?.[0]?.message?.content;
      if (typeof text === 'string' && text.trim()) {
        return { ok: true, reason: null, text: text.trim(), model: ch.model };
      }
      lastReason = reason || 'invalid_response';
    }
    return { ok: false, reason: lastReason, text: '' };
  }

  const { baseUrl, apiKey, zhidaModel } = getZhihuConfig();
  if (!apiKey) {
    return { ok: false, reason: 'not_configured', text: '' };
  }

  const { json, reason } = await fetchJson(
    `${baseUrl}/v1/chat/completions`,
    {
      method: 'POST',
      headers: buildAuthHeaders(apiKey),
      body: JSON.stringify({
        model: zhidaModel,
        stream: false,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    },
    timeoutMs,
  );

  const text = json?.choices?.[0]?.message?.content;
  if (typeof text === 'string' && text.trim()) {
    return { ok: true, reason: null, text: text.trim(), model: zhidaModel };
  }
  return { ok: false, reason: reason || 'invalid_response', text: '' };
}
