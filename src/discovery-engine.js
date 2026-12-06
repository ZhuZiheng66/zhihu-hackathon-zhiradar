/**
 * 知界雷达 · 透明增量发现引擎
 * 负责：
 * 1. 从个人知识库提炼透明认知画像（已掌握 / 正在追问 / 认知盲区）
 * 2. 结合用户手动微调的权重、探索激进度与屏蔽词，并发调度知乎四能力接口
 * 3. 生成「为什么推给你（关联哪篇笔记）」的强可解释增量推荐与直答对照
 */

import { TOPIC_PRESETS } from './demo-data.js';
import { askZhidaCompare, callAiText, getZhihuHot, searchWeb, searchZhihu } from './zhihu-adapter.js';

const BLIND_SPOT_MAP = [
  { match: ['自媒体口播', '自媒体', '抖音', '小红书', '口播'], suggest: ['完播率与钩子拆解', '小红书算法分发', '个人IP变现边界'] },
  { match: ['AI教育', '学习诊断', '初高中', '家长教育沟通', '教育'], suggest: ['教育产品付费转化', '家长信任建立', '错题诊断闭环'] },
  { match: ['Obsidian', '个人知识库', '知识库素材', '知识管理'], suggest: ['知识库遗忘机制', 'AI记忆检索边界', '卡片防堆积'] },
  { match: ['知乎黑客松', '黑客松', 'AI产品经理', '产品运营', '实习准备'], suggest: ['黑客松路演评委视角', '量化评估指标', 'AI产品护城河'] },
  { match: ['AI Agent', '智能体', '工作流闭环'], suggest: ['效果评估指标', '混合编排', '无状态架构'] },
  { match: ['推荐算法', '信息茧房', '注意力经济'], suggest: ['负反馈设计', '反方观点', '偶然惊喜度'] },
  { match: ['独立开发', '冷启动', '产品体验'], suggest: ['反套壳验证', '冷启动真实用户'] },
  { match: ['大湾区', '深圳实习', '全栈落地'], suggest: ['湾区政策与孵化', '系统验收边界'] },
  { match: ['具身智能', '人形机器人', '端侧AI'], suggest: ['供应链降本', '端云混合路由'] },
];

const FALLBACK_BLIND_SPOTS = ['反方评论区质疑', '热榜时间差过滤', '真实落地边界'];

const STOP_TAGS = new Set(['个人笔记', '本地导入', 'Obsidian笔记', '知界雷达收藏', '知识库素材']);

function extractNoteKeywords(note) {
  const tags = Array.isArray(note.tags) ? note.tags.filter((t) => t && !STOP_TAGS.has(t)) : [];
  const text = `${note.title || ''} ${note.content || ''}`;
  const extra = [];
  const dict = [
    '自媒体', '抖音', '小红书', '口播', 'AI教育', '学习诊断', '初高中', '家长沟通',
    '知乎黑客松', '个人知识库', 'Obsidian', 'AI Agent', '智能体', '工作流', '开源',
    '独立开发', '冷启动', '产品体验', 'AI产品经理', '产品运营', '作品集', '黑客松',
    '个人IP', 'Build in Public', '实习', '大湾区', '深圳', '科研', '注意力',
    '自我教育', '推荐算法', '信息茧房', '端侧AI', '多模态', '具身智能', '人形机器人',
    '知乎生态', '观点对照', '认知盲区', '负反馈',
  ];
  for (const term of dict) {
    if (text.includes(term) && !tags.includes(term)) {
      extra.push(term);
    }
  }
  return [...new Set([...tags, ...extra])];
}

function buildTagItem(label, enabled, weight, reason) {
  return { label, enabled, weight, reason };
}

/**
 * 1. 分析知识库，生成透明认知画像与检索计划
 */
export function analyzeKnowledgeBase(notes = []) {
  const safeNotes = Array.isArray(notes) ? notes : [];
  const freq = new Map();

  // 对排在最前面的近期 8 篇笔记给予 2x 权重，优先反映近期真实主线
  safeNotes.forEach((note, idx) => {
    const recencyWeight = idx < 8 ? 2 : 1;
    for (const kw of extractNoteKeywords(note)) {
      freq.set(kw, (freq.get(kw) || 0) + recencyWeight);
    }
  });

  const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1]);

  // 出现多次或排前的作为「已掌握/核心底座」（默认开启适度降权，防止只推重复基础）
  const mastered = sorted
    .slice(0, Math.min(3, Math.max(1, Math.floor(sorted.length / 3))))
    .map(([label, count]) =>
      buildTagItem(label, true, -1, `已在 ${count} 篇笔记中沉淀，默认适当降权避免重复`),
    );

  // 其余高频主题作为「正在追问」
  const masteredSet = new Set(mastered.map((m) => m.label));
  const focusing = sorted
    .filter(([label]) => !masteredSet.has(label))
    .slice(0, 5)
    .map(([label]) => buildTagItem(label, true, 2, '当前知识库重点关注，加权搜寻新进展'));

  // 如果笔记较少，保证至少有 focusing
  if (focusing.length === 0 && sorted.length > 0) {
    focusing.push(buildTagItem(sorted[0][0], true, 2, '当前核心主题，加权探索'));
  }

  // 根据已有关键词推导「认知盲区」
  const allLabels = new Set(sorted.map(([k]) => k));
  const blindSpotCandidates = [];
  for (const rule of BLIND_SPOT_MAP) {
    if (rule.match.some((m) => allLabels.has(m))) {
      for (const s of rule.suggest) {
        if (!allLabels.has(s) && !blindSpotCandidates.includes(s)) {
          blindSpotCandidates.push(s);
        }
      }
    }
  }
  for (const fb of FALLBACK_BLIND_SPOTS) {
    if (!allLabels.has(fb) && !blindSpotCandidates.includes(fb) && blindSpotCandidates.length < 4) {
      blindSpotCandidates.push(fb);
    }
  }

  const blindSpots = blindSpotCandidates.slice(0, 4).map((label) =>
    buildTagItem(label, true, 3, '你的笔记尚未覆盖该视角，AI 将主动补齐'),
  );

  const focusingTerms = focusing.filter((x) => x.enabled).map((x) => x.label);
  const blindTerms = blindSpots.filter((x) => x.enabled).map((x) => x.label);

  const plannedQueries = {
    zhihuSearch: [...focusingTerms.slice(0, 2), ...blindTerms.slice(0, 2)].join(' ') || 'AI 个人知识库 推荐',
    webSearch: [...blindTerms.slice(0, 2), ...focusingTerms.slice(0, 2)].join(' ') || 'AI Agent 前沿实践',
    zhihuHotFilter: [...allLabels].slice(0, 4),
  };

  return {
    noteCount: safeNotes.length,
    mastered,
    focusing,
    blindSpots,
    plannedQueries,
  };
}

function findBestRelatedNote(candidate, notes) {
  if (!notes.length) return null;
  const candText = `${candidate.title} ${candidate.summary} ${(candidate.keywords || []).join(' ')}`.toLowerCase();
  let best = null;
  let bestScore = 0;

  for (const note of notes) {
    const kws = extractNoteKeywords(note);
    let score = 0;
    for (const kw of kws) {
      if (candText.includes(kw.toLowerCase())) score += 3;
    }
    const titleWords = (note.title || '').split(/[\s，,。：:]+/).filter((w) => w.length >= 2);
    for (const w of titleWords) {
      if (candText.includes(w.toLowerCase())) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = note;
    }
  }
  return best ? { note: best, overlapScore: bestScore } : null;
}

function normalizeExplorationLevel(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 45;
  return Math.max(0, Math.min(100, n));
}

function inferIncrementalTag(candidate, blindTerms, explorationLevel) {
  const hay = `${candidate.title} ${candidate.summary} ${(candidate.keywords || []).join(' ')}`;
  if (candidate.sourceType === 'zhihu_hot') return '热榜碰撞';
  if (blindTerms.some((t) => hay.includes(t))) return '补盲区';
  if (candidate.counterView && (hay.includes('反方') || hay.includes('质疑') || hay.includes('边界') || explorationLevel >= 55)) {
    return '反方观点';
  }
  if (candidate.sourceType === 'web_search') return '前沿进展';
  return '深度延伸';
}

/**
 * 2. 增量发现主流程（并发调用知乎三路数据源 + 透明重排与理由生成）
 */
function normalizeUrlForDedupe(rawUrl) {
  if (!rawUrl) return '';
  try {
    const u = new URL(String(rawUrl));
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '').toLowerCase();
  } catch {
    return String(rawUrl).split('?')[0].replace(/\/+$/, '').toLowerCase();
  }
}

function normalizeTitleForDedupe(title) {
  return String(title || '')
    .replace(/\s*[-–—|]\s*(知乎|知乎专栏)\s*$/i, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
}

const SPAM_AD_PATTERNS = [
  '链99', '外链', '软文代发', '代发软文', 'seo优化推广', '加微vx',
  '知云题库', '赶考状元', '柯尼卡美能达', '官方旗舰店', '限时特惠', '免费领取资料',
];

function isLowQualitySpam(item) {
  const hay = `${item.title || ''} ${item.summary || ''} ${item.author || ''}`.toLowerCase();
  return SPAM_AD_PATTERNS.some((p) => hay.includes(p));
}

async function reviewCandidatesWithAi({ candidates, notes, searchQuery, sampleMode }) {
  if (sampleMode || !candidates.length) {
    return { items: candidates, aiReviewed: false, aiRejectedCount: 0 };
  }

  const topBatch = candidates.slice(0, 8);
  const restBatch = candidates.slice(8);
  const noteBrief = notes
    .slice(0, 3)
    .map((n, i) => `${i + 1}. 《${n.title}》：${String(n.content || '').slice(0, 80)}`)
    .join('\n');

  const candidateBrief = topBatch
    .map(
      (c, i) =>
        `[${i + 1}] 来源=${c.sourceLabel} | 标题=《${c.title}》 | 摘要=${String(c.summary || '').slice(0, 110)}`,
    )
    .join('\n');

  const systemPrompt = [
    '你是用户的私人知识审稿官，请通读以下候选帖子并严格按每行一条的格式输出审稿结果（不要输出其他废话）：',
    '格式1（保留）：KEEP | 序号 | 0-100分 | 标签(补盲区/反方观点/前沿进展/深度延伸) | 一句话推荐理由(20-45字，说明对用户当前需求的具体帮助)',
    '格式2（淘汰）：DROP | 序号 | 淘汰原因',
    '淘汰标准：产品推广软文、新闻通稿、与用户核心需求完全无关的跑偏行业帖必须 DROP。',
  ].join('\n');

  const userPrompt = `用户当前目标/检索需求：${searchQuery || '结合知识库寻找增量新知'}\n用户已有笔记：\n${noteBrief || '暂无笔记'}\n\n待审稿候选列表：\n${candidateBrief}`;

  const aiRes = await callAiText({ systemPrompt, userPrompt, timeoutMs: 18000, sampleMode });
  if (!aiRes.ok || !aiRes.text) {
    return { items: candidates, aiReviewed: false, aiRejectedCount: 0 };
  }

  const lines = aiRes.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const decisionMap = new Map();

  for (const line of lines) {
    const keepMatch = line.match(/^KEEP\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*([^|]+)\|\s*(.+)$/i);
    if (keepMatch) {
      const idx = Number(keepMatch[1]) - 1;
      if (idx >= 0 && idx < topBatch.length) {
        decisionMap.set(idx, {
          keep: true,
          score: Number(keepMatch[2]),
          tag: keepMatch[3].trim(),
          why: keepMatch[4].trim(),
        });
      }
      continue;
    }
    const dropMatch = line.match(/^DROP\s*\|\s*(\d+)/i);
    if (dropMatch) {
      const idx = Number(dropMatch[1]) - 1;
      if (idx >= 0 && idx < topBatch.length) {
        decisionMap.set(idx, { keep: false });
      }
    }
  }

  if (decisionMap.size === 0) {
    return { items: candidates, aiReviewed: false, aiRejectedCount: 0 };
  }

  let rejectedCount = 0;
  const reviewed = [];
  topBatch.forEach((item, idx) => {
    const d = decisionMap.get(idx);
    if (!d) {
      reviewed.push(item);
      return;
    }
    if (!d.keep) {
      rejectedCount += 1;
      return;
    }
    reviewed.push({
      ...item,
      incrementalScore: Number.isFinite(d.score) ? d.score : item.incrementalScore,
      incrementalTag: d.tag || item.incrementalTag,
      whyRecommend: d.why.length >= 6 ? d.why : item.whyRecommend,
      aiReviewed: true,
    });
  });

  const finalItems = reviewed.length > 0 ? [...reviewed, ...restBatch] : candidates.slice(0, 3);
  finalItems.sort((a, b) => b.incrementalScore - a.incrementalScore);
  return { items: finalItems, aiReviewed: true, aiRejectedCount: rejectedCount };
}

async function planSearchQueriesWithAi({ notes, enabledFocusing, enabledBlind, searchQuery, sampleMode }) {
  // 只有配置了独立 LLM_API_KEY 且非示例模式才启用 AI 读笔记生成搜词（避免消耗知乎直答每日 100 次额度）
  if (sampleMode || !process.env.LLM_API_KEY || (!notes.length && !searchQuery)) {
    return null;
  }

  const noteSummary = notes
    .slice(0, 4)
    .map((n, i) => `${i + 1}. 《${n.title}》：${String(n.content || '').slice(0, 85)}`)
    .join('\n');

  const systemPrompt = [
    '你是知识发现搜索规划师。请读懂用户笔记和关注方向，写出两路高质量中文检索词（只输出严格两行，不要引号和解释）：',
    'ZHIHU: <2-4个适合在知乎搜高赞实操回答的短语，总长不超过22字>',
    'WEB: <2-4个适合在全网搜最新案例或方法论的短语，总长不超过22字>',
  ].join('\n');

  const userPrompt = `用户明确需求：${searchQuery || '未单独指定，请依据笔记与规则自动发现'}\n正在追问：${enabledFocusing.join('、') || '无'}\n希望补齐盲区：${enabledBlind.join('、') || '无'}\n近期笔记：\n${noteSummary || '暂无'}`;

  const aiRes = await callAiText({ systemPrompt, userPrompt, timeoutMs: 7000, sampleMode });
  if (!aiRes.ok || !aiRes.text) return null;

  const zhihuMatch = aiRes.text.match(/^ZHIHU\s*[:：]\s*(.+)$/im);
  const webMatch = aiRes.text.match(/^WEB\s*[:：]\s*(.+)$/im);
  const zhihuQuery = zhihuMatch?.[1]?.replace(/["'“”`]/g, '').trim().slice(0, 40) || '';
  const webQuery = webMatch?.[1]?.replace(/["'“”`]/g, '').trim().slice(0, 40) || '';

  if (!zhihuQuery && !webQuery) return null;
  return { zhihuQuery, webQuery };
}

export async function discoverIncremental({
  notes = [],
  profile = null,
  explorationLevel = 45,
  blockedTerms = [],
  sourceFilter = 'all',
  sampleMode = false,
  samplePresetId = '',
  searchQuery = '',
  aiReview = true,
} = {}) {
  const safeNotes = Array.isArray(notes) ? notes : [];
  const activeProfile = profile || analyzeKnowledgeBase(safeNotes);

  const enabledFocusing = (activeProfile.focusing || []).filter((t) => t.enabled).map((t) => t.label);
  const enabledBlind = (activeProfile.blindSpots || []).filter((t) => t.enabled).map((t) => t.label);
  const enabledMastered = (activeProfile.mastered || []).filter((t) => t.enabled).map((t) => t.label);
  const cleanBlocked = (Array.isArray(blockedTerms) ? blockedTerms : [])
    .map((s) => String(s).trim().toLowerCase())
    .filter(Boolean);

  const prompt = String(searchQuery || '').trim().slice(0, 180);
  const preset = sampleMode && TOPIC_PRESETS.find((entry) => entry.id === samplePresetId);

  let aiPlannedQuery = false;
  let zhihuQuery = prompt || [...enabledFocusing.slice(0, 3), ...enabledBlind.slice(0, 2)].join(' ') || '知识库 AI 推荐';
  let webQuery = prompt || [...enabledBlind.slice(0, 3), ...enabledFocusing.slice(0, 2)].join(' ') || 'AI Agent 前沿';

  if (!preset && !sampleMode && aiReview !== false) {
    const aiPlan = await planSearchQueriesWithAi({
      notes: safeNotes,
      enabledFocusing,
      enabledBlind,
      searchQuery: prompt,
      sampleMode,
    });
    if (aiPlan) {
      if (aiPlan.zhihuQuery) zhihuQuery = aiPlan.zhihuQuery;
      if (aiPlan.webQuery) webQuery = aiPlan.webQuery;
      aiPlannedQuery = true;
    }
  }
  const sources = [
    ...(preset ? [['editorial', 'editorial', () => ({ mode: 'demo', reason: 'preset_editorial', items: preset.candidates })]] : []),
    ['zhihu_search', 'zhihuSearch', () => searchZhihu(zhihuQuery, 10, { sampleMode })],
    ['web_search', 'webSearch', () => searchWeb(webQuery, 8, { sampleMode })],
    ['zhihu_hot', 'zhihuHot', () => getZhihuHot(6, { sampleMode })],
  ];
  const selectedSources = sources.filter(([type]) => preset ? type === 'editorial' : type !== 'editorial' && (!sourceFilter || sourceFilter === 'all' || type === sourceFilter));
  const results = await Promise.all(selectedSources.map(async ([, key, load]) => [key, await load()]));

  const safeExp = normalizeExplorationLevel(explorationLevel);
  const rawPool = results.flatMap(([, result]) => result.items.map((item) => ({
    ...item,
    _sourceMode: result.mode,
    _sourceFallbackReason: result.reason,
  })));
  const dedupedMap = new Map();
  const seenUrls = new Set();
  const seenTitles = new Set();
  let duplicateDropped = 0;

  for (const item of rawPool) {
    if (!item || !item.id) continue;
    const normUrl = normalizeUrlForDedupe(item.url);
    const normTitle = normalizeTitleForDedupe(item.title);
    if (dedupedMap.has(item.id) || (normUrl && seenUrls.has(normUrl)) || (normTitle && seenTitles.has(normTitle))) {
      duplicateDropped += 1;
      continue;
    }
    if (normUrl) seenUrls.add(normUrl);
    if (normTitle) seenTitles.add(normTitle);
    dedupedMap.set(item.id, item);
  }

  const existingTitles = new Set(safeNotes.map((n) => (n.title || '').trim().toLowerCase()));
  let filteredOutCount = duplicateDropped;

  const scored = [];
  for (const item of dedupedMap.values()) {
    const titleLower = (item.title || '').trim().toLowerCase();
    if (existingTitles.has(titleLower) || isLowQualitySpam(item)) {
      filteredOutCount += 1;
      continue;
    }

    const fullText = `${item.title} ${item.summary} ${item.keyPoint || ''} ${(item.keywords || []).join(' ')}`.toLowerCase();
    if (cleanBlocked.some((b) => fullText.includes(b))) {
      filteredOutCount += 1;
      continue;
    }

    const rel = findBestRelatedNote(item, safeNotes);
    const relatedNote = rel?.note || null;
    const overlap = rel?.overlapScore || 0;

    // 热榜交集过滤：无交集且探索度较低时过滤掉纯娱乐/无关热榜
    if (item.sourceType === 'zhihu_hot' && overlap === 0 && safeExp < 70) {
      filteredOutCount += 1;
      continue;
    }

    let score = 40;
    // 正在追问加权
    for (const f of enabledFocusing) {
      if (fullText.includes(f.toLowerCase())) score += 16;
    }
    // 认知盲区强加权
    let matchedBlind = '';
    for (const b of enabledBlind) {
      if (fullText.includes(b.toLowerCase())) {
        score += 22;
        if (!matchedBlind) matchedBlind = b;
      }
    }
    // 已掌握适度降权（避免总是推看过的东西）
    let hitMastered = 0;
    for (const m of enabledMastered) {
      if (fullText.includes(m.toLowerCase())) hitMastered += 1;
    }
    if (hitMastered > 0 && !matchedBlind) {
      score -= Math.min(18, hitMastered * 6);
    }

    // 探索激进度调节：高激进度更偏向跨界/热榜/全网前沿，低激进度偏向笔记强相关
    const exploreRatio = safeExp / 100;
    score += overlap * (1.8 - exploreRatio);
    if (item.sourceType === 'web_search' || item.sourceType === 'zhihu_hot') {
      score += exploreRatio * 18;
    }
    score += Math.round((item.metrics?.authority || 0.85) * 12);

    const incrementalTag = inferIncrementalTag(item, enabledBlind, safeExp);
    let whyRecommend;
    if (!relatedNote) {
      whyRecommend = `跨界探索推荐（暂未直接命中已有笔记），为你拓展「${incrementalTag}」新视野`;
    } else if (matchedBlind) {
      whyRecommend = `关联笔记《${relatedNote.title}》，专门补齐你尚未覆盖的「${matchedBlind}」盲区`;
    } else if (item.sourceType === 'zhihu_hot') {
      whyRecommend = `热榜议题与你笔记《${relatedNote.title}》产生交集，可用来捕捉最新风向`;
    } else {
      whyRecommend = `基于笔记《${relatedNote.title}》延伸，提供「${incrementalTag}」增量视角`;
    }

    scored.push({
      ...item,
      incrementalScore: Math.round(score),
      incrementalTag,
      anchorNoteTitle: relatedNote?.title || '',
      anchorNoteId: relatedNote?.id || '',
      whyRecommend,
    });
  }

  scored.sort((a, b) => b.incrementalScore - a.incrementalScore);

  let finalItems = scored;
  let aiReviewed = false;
  let aiRejectedCount = 0;
  if (aiReview !== false && !preset && !sampleMode) {
    const reviewRes = await reviewCandidatesWithAi({
      candidates: scored,
      notes: safeNotes,
      searchQuery: prompt || zhihuQuery,
      sampleMode,
    });
    finalItems = reviewRes.items;
    aiReviewed = reviewRes.aiReviewed;
    aiRejectedCount = reviewRes.aiRejectedCount;
    filteredOutCount += aiRejectedCount;
  }

  const sourceStates = Object.fromEntries(results.map(([key, { mode, reason }]) => [key, { mode, reason }]));
  const sourceModes = Object.fromEntries(sources.map(([, key]) => [key, sourceStates[key]?.mode || 'not_requested']));
  const selectedModes = new Set(results.map(([, result]) => result.mode));

  return {
    mode: selectedModes.size > 1 ? 'mixed' : selectedModes.values().next().value || 'demo',
    sourceModes,
    sourceStates,
    items: finalItems.slice(0, 12),
    transparentLog: {
      zhihuQuery,
      webQuery,
      candidateTotal: rawPool.length,
      filteredOutCount,
      aiPlannedQuery,
      aiReviewed,
      aiRejectedCount,
      returnedCount: Math.min(12, finalItems.length),
      explorationLevel: safeExp,
      blockedTerms: cleanBlocked,
    },
  };
}

/**
 * 3. 直答 Agent 对照拆解（可选 LLM 增强，默认走知乎直答适配器）
 */
export async function compareWithKnowledgeBase({ item, notes = [], allowLlmEnhance = false, sampleMode = false }) {
  if (!item || !item.title) {
    throw new Error('缺少待对照的内容条目');
  }
  const safeNotes = Array.isArray(notes) ? notes : [];
  const rel = findBestRelatedNote(item, safeNotes);
  const relatedNote = rel?.note || null;

  const baseCompare = {
    ...await askZhidaCompare(item, relatedNote, { sampleMode }),
    anchorNoteId: relatedNote?.id || '',
  };

  // 仅在用户显式授权且配置了 LLM_API_BASE + LLM_API_KEY 时才进行额外 LLM 增强
  const llmBase = (process.env.LLM_API_BASE || '').replace(/\/+$/, '');
  const llmKey = process.env.LLM_API_KEY || '';
  const llmModel = process.env.LLM_MODEL || 'gpt-4o-mini';

  if (!sampleMode && allowLlmEnhance && llmBase && llmKey && relatedNote) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const resp = await fetch(`${llmBase}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${llmKey}`,
        },
        body: JSON.stringify({
          model: llmModel,
          temperature: 0.3,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                '你是知乎直答对照助手。请严格输出 JSON，包含 consensus（共识）、conflict（冲突或边界提醒）、blindSpotFilled（补齐的盲区）、nextAction（下一步建议）四个中文字段，简明扼要。',
            },
            {
              role: 'user',
              content: `用户已有笔记：《${relatedNote.title}》\n${relatedNote.content}\n\n新发现内容：《${item.title}》\n${item.summary}\n补充观点：${item.keyPoint || ''}`,
            },
          ],
        }),
        signal: controller.signal,
      });
      if (resp.ok) {
        const data = await resp.json();
        const raw = data?.choices?.[0]?.message?.content;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed.consensus && parsed.conflict) {
            return {
              ...baseCompare,
              consensus: parsed.consensus,
              conflict: parsed.conflict,
              blindSpotFilled: parsed.blindSpotFilled || baseCompare.blindSpotFilled,
              nextAction: parsed.nextAction || baseCompare.nextAction,
              llmEnhanced: true,
            };
          }
        }
      }
    } catch {
      // 静默回退到基础直答结果
    } finally {
      clearTimeout(timer);
    }
  }

  return baseCompare;
}

/**
 * 4. 30 秒引导建库：将用户的自然语言目标与卡点转化为结构化初始笔记
 */
export function bootstrapKnowledgeBase({ goal = '', background = '', blocker = '' } = {}) {
  const cleanGoal = String(goal || '').trim();
  if (!cleanGoal) {
    throw new Error('请先写一句你最近想做的事情');
  }
  const cleanBg = String(background || '').trim();
  const cleanBlocker = String(blocker || '').trim();

  // 从目标和卡点提取关键词（命中词典 + 自然短语切分）
  const combined = `${cleanGoal} ${cleanBg} ${cleanBlocker}`;
  const dictHits = extractNoteKeywords({ title: cleanGoal, content: `${cleanBg} ${cleanBlocker}`, tags: [] });
  const phraseChunks = combined
    .split(/[\s,，。；;、/|+]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 12);

  const tags = [...new Set([...dictHits, ...phraseChunks])].slice(0, 6);
  const today = new Date().toISOString().slice(0, 10);

  const notes = [
    {
      id: `note-boot-1-${Date.now()}`,
      title: `近期目标：${cleanGoal.slice(0, 48)}`,
      tags: tags.length ? tags : ['近期目标'],
      content: `我想做成的事：${cleanGoal}${cleanBg ? `\n已有基础：${cleanBg}` : ''}`,
      updatedAt: today,
    },
  ];

  if (cleanBlocker || cleanBg) {
    notes.push({
      id: `note-boot-2-${Date.now() + 1}`,
      title: cleanBlocker ? `当前卡点：${cleanBlocker.slice(0, 42)}` : `已有积累与待补方向`,
      tags: tags.slice(0, 4),
      content: `${cleanBlocker ? `最想突破的卡点：${cleanBlocker}\n` : ''}${cleanBg ? `目前已经掌握/做过的部分：${cleanBg}` : '希望 AI 帮我补充一手实操经验、避坑指南与反方视角。'}`,
      updatedAt: today,
    });
  }

  return notes;
}

/**
 * 5. 两轮对话式需求澄清（结合已有笔记反问 1 轮关键约束，随后收敛成高精度检索词与初始笔记）
 */
export async function clarifyUserNeed({ notes = [], messages = [], sampleMode = false } = {}) {
  const safeNotes = Array.isArray(notes) ? notes : [];
  const cleanMsgs = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content.trim() }));

  const userMsgs = cleanMsgs.filter((m) => m.role === 'user');
  if (!userMsgs.length) {
    throw new Error('请先输入你最近想做的事情或困惑');
  }

  const firstGoal = userMsgs[0].content;
  const noteContext = safeNotes
    .slice(0, 4)
    .map((n) => `《${n.title}》`)
    .join('、');

  // 第 1 轮：反问 1 句聚焦问题 + 给出 3-4 个快捷选项
  if (userMsgs.length === 1) {
    const fallbackReply = {
      ready: false,
      reply: `收到，你想推进「${firstGoal.slice(0, 32)}」${noteContext ? `（我会结合你的笔记 ${noteContext} 来匹配）` : ''}。为了不搜出一堆泛泛而谈的水文，我想再确认一步：你现在最优先想看哪一类实操帖子？`,
      quickOptions: [
        '从 0 到 1 冷启动与第一批真实用户',
        '具体技术实现路径与避坑踩雷复盘',
        '商业化变现模式与反方泼冷水视角',
      ],
    };

    if (sampleMode) return fallbackReply;

    const aiRes = await callAiText({
      systemPrompt:
        '你是用户的知识发现助手。用户刚说了一个想法，请你结合他的已有笔记，输出纯 JSON：{"reply":"先简短肯定并反问1个最能收窄搜索范围的澄清问题（45字内）","quickOptions":["选项1（12字内）","选项2（12字内）","选项3（12字内）"]}。不要输出任何多余文字。',
      userPrompt: `用户当前想法：${firstGoal}\n用户已有笔记：${noteContext || '暂无'}`,
      timeoutMs: 9000,
      sampleMode,
    });

    if (aiRes.ok && aiRes.text) {
      try {
        const cleaned = aiRes.text.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
        const match = cleaned.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (typeof parsed.reply === 'string' && parsed.reply.trim()) {
            return {
              ready: false,
              reply: parsed.reply.trim(),
              quickOptions: Array.isArray(parsed.quickOptions) && parsed.quickOptions.length
                ? parsed.quickOptions.slice(0, 4).map((x) => String(x).trim()).filter(Boolean)
                : fallbackReply.quickOptions,
            };
          }
        }
      } catch {
        // 回退本地高质量澄清
      }
    }
    return fallbackReply;
  }

  // 第 2 轮：收敛成结构化笔记 + 精准检索词
  const followUp = userMsgs.slice(1).map((m) => m.content).join('；');
  const notesCreated = bootstrapKnowledgeBase({ goal: firstGoal, blocker: followUp });
  let refinedQuery = `${firstGoal} ${followUp}`.replace(/\s+/g, ' ').trim().slice(0, 60);

  if (!sampleMode) {
    const aiRes = await callAiText({
      systemPrompt:
        '请把用户的想法和补充约束提炼成一条适合在知乎搜索的高信噪比检索词（2-4个核心短语用空格隔开，总长度不超过30字，只输出检索词本身，不要引号和解释）。',
      userPrompt: `核心想法：${firstGoal}\n补充限定：${followUp}`,
      timeoutMs: 8000,
      sampleMode,
    });
    if (aiRes.ok && aiRes.text && aiRes.text.length <= 48) {
      refinedQuery = aiRes.text.replace(/["'“”`]/g, '').trim();
    }
  }

  return {
    ready: true,
    reply: `需求已明确！我已将你的想法整理入库，并按「${refinedQuery}」去知乎逐篇审稿筛选。`,
    notes: notesCreated,
    refinedQuery,
  };
}
