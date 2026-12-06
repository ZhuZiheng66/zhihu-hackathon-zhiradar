const STORAGE_KEY = 'zhiradar_state_v1';
const INITIAL_FEED_LIMIT = 5;
const DEFAULT_SAMPLE_ID = 'ai-builder';
const DEFAULT_TOPIC_ID = 'topic-ai-practice';

const state = {
  sampleKbs: [],
  obsidianAvailable: false,
  activeSampleId: DEFAULT_SAMPLE_ID,
  initialized: false,
  sampleSession: null,
  livePreset: false,
  modeInfo: null,
  notes: [],
  kbSearchQuery: '',
  profile: null,
  explorationLevel: 45,
  blockedTerms: [],
  sourceFilter: 'all',
  feedItems: [],
  feedLog: null,
  feedFeedback: null,
  showAllFeed: false,
  currentCompareItem: null,
  seq: { analyze: 0, discover: 0, compare: 0, bootstrap: 0 },
};

const el = (id) => document.getElementById(id);
const drawerIds = ['kbDrawer', 'algoDrawer'];
const modalIds = ['bootstrapModal', 'addNoteModal', 'compareModal', 'modeModal'];
const modalOpeners = new Map();
let activeDrawer = null;
let drawerOpener = null;

function showToast(msg) {
  const toast = el('toast');
  toast.textContent = msg;
  toast.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    toast.hidden = true;
  }, 2400);
}

function saveLocalState() {
  if (state.sampleSession) return true;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        initialized: true,
        activeSampleId: state.activeSampleId,
        notes: state.notes,
        explorationLevel: state.explorationLevel,
        blockedTerms: state.blockedTerms,
      }),
    );
    return true;
  } catch {
    showToast('本地存储空间已满，当前改动仅在本次会话有效');
    return false;
  }
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function safeHttpUrl(rawUrl) {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(String(rawUrl), window.location.origin);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

function safeInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

async function requestJson(url, options = {}, timeoutMs = 26_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || `服务返回异常（${res.status}）`);
    }
    return data;
  } catch (err) {
    if (controller.signal.aborted) throw new Error('等待超时，请稍后重试');
    if (err instanceof TypeError) throw new Error('暂时无法连接知界雷达服务');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function apiPost(url, payload) {
  return requestJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getActiveModal() {
  return [...modalOpeners.keys()].at(-1) || null;
}

function updateOverlayState() {
  const modalId = getActiveModal();
  const hasOverlay = Boolean(modalId || activeDrawer);
  el('pageHeader').inert = hasOverlay;
  el('mainContent').inert = hasOverlay;
  for (const id of drawerIds) el(id).inert = Boolean(modalId);
  for (const id of modalIds) el(id).inert = Boolean(modalId && modalId !== id);
  document.body.classList.toggle('overlay-open', hasOverlay);
}

function showModal(id, focusId) {
  const modal = el(id);
  if (!modal.hidden) return;
  modalOpeners.set(id, document.activeElement);
  modal.hidden = false;
  updateOverlayState();
  (focusId ? el(focusId) : modal.querySelector('.icon-close'))?.focus();
}

function hideModal(id, restoreFocus = true) {
  if (el(id).hidden) return;
  const opener = modalOpeners.get(id);
  modalOpeners.delete(id);
  el(id).hidden = true;
  if (id === 'compareModal') {
    state.seq.compare += 1;
    state.currentCompareItem = null;
  } else if (id === 'bootstrapModal') {
    state.seq.bootstrap += 1;
    el('bootstrapSubmitBtn').disabled = false;
    el('bootstrapSubmitBtn').textContent = '生成我的知识库并推荐';
  }
  updateOverlayState();
  if (restoreFocus && opener?.isConnected) opener.focus();
}

function openDrawer(drawerId, opener = document.activeElement) {
  if (!activeDrawer) drawerOpener = opener;
  activeDrawer = drawerId;
  for (const id of drawerIds) el(id).hidden = id !== drawerId;
  el('drawerBackdrop').hidden = false;
  el('openKbDrawerBtn').setAttribute('aria-expanded', String(drawerId === 'kbDrawer'));
  el('openAlgoDrawerBtn').setAttribute('aria-expanded', String(drawerId === 'algoDrawer'));
  updateOverlayState();
  el(drawerId).querySelector('.icon-close')?.focus();
}

function closeAllDrawers() {
  if (!activeDrawer) return;
  activeDrawer = null;
  for (const id of drawerIds) el(id).hidden = true;
  el('drawerBackdrop').hidden = true;
  el('openKbDrawerBtn').setAttribute('aria-expanded', 'false');
  el('openAlgoDrawerBtn').setAttribute('aria-expanded', 'false');
  updateOverlayState();
  if (drawerOpener?.isConnected) drawerOpener.focus();
  drawerOpener = null;
}

function handleOverlayKeys(event) {
  const modalId = getActiveModal();
  if (!modalId && !activeDrawer) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (modalId) hideModal(modalId);
    else closeAllDrawers();
    return;
  }
  if (event.key !== 'Tab') return;
  const layer = el(modalId || activeDrawer);
  const focusable = [...layer.querySelectorAll(
    'button:not(:disabled), a[href], select:not(:disabled), input:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]',
  )].filter((node) => node.getClientRects().length);
  if (!focusable.length) return;
  const currentIndex = focusable.indexOf(document.activeElement);
  if (currentIndex === -1 || (event.shiftKey ? currentIndex === 0 : currentIndex === focusable.length - 1)) {
    event.preventDefault();
    (event.shiftKey ? focusable.at(-1) : focusable[0]).focus();
  }
}

function renderNotes() {
  el('noteCountBadge').textContent = `${state.notes.length} 篇`;
  const container = el('noteList');
  if (!state.notes.length) {
    container.innerHTML = `<div class="empty-state">知识库还是空的，点击上方「+ 新建笔记」或拖入 .md 文件开始吧。</div>`;
    return;
  }

  const q = state.kbSearchQuery.trim().toLowerCase();
  const visibleNotes = q
    ? state.notes.filter((n) =>
        `${n.title} ${(n.tags || []).join(' ')} ${n.content}`.toLowerCase().includes(q),
      )
    : state.notes;

  if (!visibleNotes.length) {
    container.innerHTML = `<div class="empty-state">没有找到包含「${escapeHtml(state.kbSearchQuery)}」的笔记。</div>`;
    return;
  }

  container.innerHTML = visibleNotes
    .map(
      (note) => `
      <article class="note-card" data-note-id="${escapeHtml(note.id)}" tabindex="-1" aria-label="${escapeHtml(note.title)}">
        <div class="note-card-head">
          <h3 class="note-title">${escapeHtml(note.title)}</h3>
          <button class="note-delete" data-delete-note="${escapeHtml(note.id)}" type="button" aria-label="删除笔记：${escapeHtml(note.title)}" title="删除笔记">×</button>
        </div>
        <div class="note-tags">
          ${(note.tags || []).map((t) => `<span class="mini-tag">${escapeHtml(t)}</span>`).join('')}
        </div>
        <details class="note-details">
          <summary>阅读笔记</summary>
          <p class="note-content">${escapeHtml(note.content)}</p>
        </details>
      </article>
    `,
    )
    .join('');

  container.querySelectorAll('[data-delete-note]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-delete-note');
      state.notes = state.notes.filter((n) => n.id !== id);
      saveLocalState();
      renderNotes();
      await analyzeAndDiscover();
      showToast('已移除该笔记');
    });
  });
}

function renderProfile() {
  const p = state.profile;
  if (!p) {
    for (const id of ['focusingChips', 'blindSpotChips', 'masteredChips']) el(id).textContent = '暂无标签';
    el('plannedQueriesBox').textContent = '生成推荐后可查看本次检索词。';
    return;
  }

  const renderGroup = (containerId, list, cls, groupKey) => {
    const box = el(containerId);
    if (!list || !list.length) {
      box.innerHTML = `<span style="font-size:12px;color:#8b95a5;">暂无标签</span>`;
      return;
    }
    box.innerHTML = list
      .map(
        (item, idx) => `
        <button
          type="button"
          class="algo-chip ${item.enabled ? 'active' : ''} ${cls}"
          data-group="${groupKey}"
          data-index="${idx}"
          aria-pressed="${Boolean(item.enabled)}"
          title="${escapeHtml(item.reason || '')}"
        >
          <span>${item.enabled ? '✓' : '+'}</span>
          <span>${escapeHtml(item.label)}</span>
        </button>
      `,
      )
      .join('');

    box.querySelectorAll('.algo-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const g = chip.getAttribute('data-group');
        const i = Number(chip.getAttribute('data-index'));
        state.profile[g][i].enabled = !state.profile[g][i].enabled;
        renderProfile();
        box.querySelector(`[data-index="${i}"]`)?.focus();
      });
    });
  };

  renderGroup('focusingChips', p.focusing, 'focus', 'focusing');
  renderGroup('blindSpotChips', p.blindSpots, 'blind', 'blindSpots');
  renderGroup('masteredChips', p.mastered, 'mastered', 'mastered');

  const enabledFocus = (p.focusing || []).filter((x) => x.enabled).map((x) => x.label);
  const enabledBlind = (p.blindSpots || []).filter((x) => x.enabled).map((x) => x.label);
  const zhihuQ = [...enabledFocus.slice(0, 3), ...enabledBlind.slice(0, 2)].join(' ') || 'AI 个人知识库';
  const webQ = [...enabledBlind.slice(0, 3), ...enabledFocus.slice(0, 2)].join(' ') || 'AI Agent 前沿';

  el('plannedQueriesBox').innerHTML = `
    <div><strong>知乎搜索：</strong>${escapeHtml(zhihuQ)}</div>
    <div><strong>全网前沿：</strong>${escapeHtml(webQ)}</div>
    <div><strong>热榜过滤：</strong>与当前 ${state.notes.length} 篇笔记做交集</div>
  `;
}

function renderBlockedTerms() {
  const box = el('blockedChips');
  if (!state.blockedTerms.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = state.blockedTerms
    .map(
      (term) => `
      <button type="button" class="algo-chip blocked" data-unblock="${escapeHtml(term)}" title="点击恢复">
        <span>×</span>
        <span>${escapeHtml(term)}</span>
      </button>
    `,
    )
    .join('');

  box.querySelectorAll('[data-unblock]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const term = btn.getAttribute('data-unblock');
      state.blockedTerms = state.blockedTerms.filter((t) => t !== term);
      saveLocalState();
      renderBlockedTerms();
      await runDiscover();
      showToast(`已取消屏蔽「${term}」`);
    });
  });
}

function updateExploreLabel(val) {
  const n = Number(val);
  let desc = '均衡';
  if (n <= 30) desc = '稳健';
  else if (n >= 65) desc = '破圈';
  el('exploreValueLabel').textContent = `${n}% · ${desc}增量`;
  el('exploreSlider').setAttribute('aria-valuetext', `${n}% · ${desc}增量`);
  el('algoSummaryBadge').textContent = `${desc} ${n}%`;
}

function badgeClassForTag(tag) {
  if (tag === '补盲区') return 'blind';
  if (tag === '反方观点') return 'counter';
  if (tag === '热榜碰撞') return 'hot';
  if (tag === '前沿进展') return 'frontier';
  return 'deep';
}

const sourceFallbackLabels = {
  preset_editorial: '站内编写，非实时知乎结果',
  sample_mode: '当前选用内置示例',
  not_configured: '未配置实时接口',
  timeout: '实时接口响应超时',
  upstream_error: '实时接口暂不可用',
  invalid_response: '实时数据格式异常',
};

function findAnchorNote(item) {
  return (item.anchorNoteId && state.notes.find((note) => String(note.id) === String(item.anchorNoteId))) ||
    (item.anchorNoteTitle && state.notes.find((note) => note.title === item.anchorNoteTitle)) ||
    null;
}

function openAnchorNote(item, opener) {
  const note = findAnchorNote(item);
  if (!note) return;
  state.kbSearchQuery = '';
  el('kbSearchInput').value = '';
  renderNotes();
  openDrawer('kbDrawer', opener);
  const card = [...el('noteList').querySelectorAll('.note-card')]
    .find((node) => node.dataset.noteId === String(note.id));
  if (!card) return;
  card.classList.add('is-anchor');
  card.querySelector('details').open = true;
  card.focus({ preventScroll: true });
  card.scrollIntoView({ block: 'nearest' });
}

function renderFeed(items, result = state.feedLog) {
  const log = result?.transparentLog;
  const caption = el('transparentLogBar');
  caption.hidden = !log;
  if (log) {
    const mode = result.editorial ? '站内预设 · 非实时榜单' : result.mode === 'live' ? '实时数据' :
      result.mode === 'mixed' ? '部分来源使用演示数据补位' : '演示数据';
    const aiNote = log.aiReviewed ? ` · AI 已通读审稿（淘汰 ${log.aiRejectedCount || 0} 条跑偏/低质内容）` : '';
    caption.textContent = `${mode} · 筛选 ${log.candidateTotal} 条候选 · 去除 ${log.filteredOutCount} 条重复、屏蔽或不相关内容${aiNote}`;
  }

  const container = el('feedList');
  const expandWrap = el('expandFeedWrap');

  if (!items.length) {
    container.innerHTML = '';
    expandWrap.hidden = true;
    return;
  }

  const visibleItems = state.showAllFeed ? items : items.slice(0, INITIAL_FEED_LIMIT);
  const restCount = items.length - visibleItems.length;

  container.innerHTML = visibleItems
    .map((item) => {
      const safeUrl = safeHttpUrl(item.url);
      const likes = safeInt(item.metrics?.likes);
      const authorityPct = Math.min(100, safeInt((item.metrics?.authority ?? 0.9) * 100));
      const anchor = findAnchorNote(item);
      const editorial = item.sourceType === 'editorial';
      const origin = item._sourceMode === 'live' ? '实时' : item._sourceMode === 'demo' ? '演示' : '';
      const originMessage = sourceFallbackLabels[item._sourceFallbackReason] || '';
      const sourceLabel = item.sourceType === 'zhihu_search' ? '知乎回答' : item.sourceLabel;
      const titleHtml = safeUrl
        ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>`
        : `<span>${escapeHtml(item.title)}</span>`;

      return `
      <article class="feed-card" data-item-id="${escapeHtml(item.id)}">
        <div class="feed-meta">
          <div class="feed-badges">
            <span class="inc-badge ${badgeClassForTag(item.incrementalTag)}">${escapeHtml(item.incrementalTag)}</span>
            ${item.aiReviewed ? `<span class="ai-reviewed-badge" title="AI 已通读摘要并确认契合你的需求">AI 已通读审稿</span>` : ''}
            <span class="source-tag">${escapeHtml(sourceLabel)} · ${escapeHtml(item.author)}</span>
            ${origin && !editorial ? `<span class="origin-tag ${origin === '实时' ? 'origin-live' : ''}" title="${escapeHtml(originMessage)}">${origin}数据</span>` : ''}
          </div>
          ${item._sourceMode === 'live' ? `<span class="feed-metrics" title="来源权重用于排序，不表示事实已被核验">赞同 ${likes} · 来源权重 ${authorityPct}%</span>` : ''}
        </div>

        <h3 class="feed-title">${titleHtml}</h3>

        <p class="feed-summary">${escapeHtml(item.summary)}</p>

        <div class="why-box">
          <p><strong>为什么推给你：</strong>${escapeHtml(item.whyRecommend)}</p>
          ${anchor ? `<button class="anchor-note" type="button" data-anchor-item="${escapeHtml(item.id)}" aria-haspopup="dialog">查看关联笔记：${escapeHtml(anchor.title)}</button>` : ''}
        </div>

        <div class="feed-actions">
          <button class="btn btn-primary-soft btn-sm" data-compare="${escapeHtml(item.id)}" type="button" aria-haspopup="dialog">直答对照拆解</button>
          <button class="btn btn-ghost btn-sm" data-save="${escapeHtml(item.id)}" type="button">+ 收入知识库</button>
          <button class="btn btn-ghost btn-sm" data-dismiss="${escapeHtml(item.id)}" type="button">屏蔽此类</button>
        </div>
      </article>
    `;
    })
    .join('');

  if (restCount > 0) {
    expandWrap.hidden = false;
    el('expandFeedBtn').textContent = `展开其余 ${restCount} 条`;
  } else {
    expandWrap.hidden = true;
  }

  container.querySelectorAll('[data-anchor-item]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.feedItems.find((entry) => String(entry.id) === btn.dataset.anchorItem);
      if (item) openAnchorNote(item, btn);
    });
  });

  container.querySelectorAll('[data-compare]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.feedItems.find((x) => x.id === btn.getAttribute('data-compare'));
      if (item) openCompareModal(item);
    });
  });

  container.querySelectorAll('[data-save]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.feedItems.find((x) => x.id === btn.getAttribute('data-save'));
      if (item) saveItemToKnowledgeBase(item);
    });
  });

  container.querySelectorAll('[data-dismiss]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const item = state.feedItems.find((x) => x.id === btn.getAttribute('data-dismiss'));
      if (!item) return;
      const firstKw = (item.keywords && item.keywords[0]) || item.title.slice(0, 8);
      if (!state.blockedTerms.includes(firstKw)) {
        state.blockedTerms.push(firstKw);
      }
      saveLocalState();
      renderBlockedTerms();
      await runDiscover();
      showToast(`已屏蔽「${firstKw}」类内容并刷新推荐`);
    });
  });
}

async function saveItemToKnowledgeBase(item) {
  const newNote = {
    id: `note-${Date.now()}`,
    title: item.title,
    tags: (item.keywords || []).slice(0, 4),
    content: `${item.summary}\n核心增量：${item.keyPoint || ''}`,
    url: item.url || '',
    updatedAt: new Date().toISOString().slice(0, 10),
  };
  state.notes.unshift(newNote);
  saveLocalState();
  renderNotes();

  let syncedObsidian = false;
  if (!state.sampleSession && state.obsidianAvailable && state.activeSampleId === 'obsidian') {
    try {
      await apiPost('/api/obsidian/save', { note: newNote });
      syncedObsidian = true;
    } catch {
      // 忽略写入失败，不影响页面本地保存
    }
  }

  const inSample = Boolean(state.sampleSession);
  await analyzeAndDiscover();
  if (inSample !== Boolean(state.sampleSession)) return;
  showToast(inSample ? '已收入示例知识库，不会改动你的笔记' :
    syncedObsidian ? '已收入知识库并同步写入你的 Obsidian' : '已收入知识库');
}

function comparisonText(value) {
  return escapeHtml(String(value ?? '').replace(/\*\*([^*]+)\*\*/g, '$1'));
}

function openCompareModal(item) {
  state.currentCompareItem = item;
  el('compareModalTitle').textContent = item.title;
  showModal('compareModal');
  return loadComparison(item);
}

async function loadComparison(item) {
  const reqId = ++state.seq.compare;
  const body = el('compareBody');
  el('compareSaveBtn').disabled = true;
  body.innerHTML = `<div class="empty-state">正在对照这条发现和你的笔记…</div>`;

  try {
    const realPresetComparison = Boolean(state.sampleSession && state.livePreset && item._sourceMode === 'live');
    const preset = state.sampleKbs.find((entry) => entry.id === state.activeSampleId);
    const data = await apiPost('/api/compare', { item, notes: realPresetComparison ? preset.notes : state.notes, sampleMode: Boolean(state.sampleSession && !realPresetComparison) });
    if (reqId !== state.seq.compare || el('compareModal').hidden) return;
    const c = data.comparison;
    const reason = sourceFallbackLabels[c.fallbackReason];
    const mode = c.mode === 'live' ? '知乎直答实时分析' : reason ? `演示对照 · ${reason}` : '演示对照';
    body.innerHTML = `
      <p class="result-mode">${escapeHtml(mode)}</p>
      <div class="compare-block">
        <h4>1. 与已有认知的共识（${comparisonText(c.anchorNoteTitle)}）</h4>
        <p>${comparisonText(c.consensus)}</p>
      </div>
      <div class="compare-block conflict">
        <h4>2. 冲突视角与边界提醒</h4>
        <p>${comparisonText(c.conflict)}</p>
      </div>
      <div class="compare-block">
        <h4>3. 替你补齐的盲区</h4>
        <p>${comparisonText(c.blindSpotFilled)}</p>
      </div>
      <div class="compare-block action">
        <h4>4. 下一步建议</h4>
        <p>${comparisonText(c.nextAction)}</p>
      </div>
      <p class="result-mode">可追溯出处：${escapeHtml(c.traceableSource)}</p>
    `;
    el('compareSaveBtn').disabled = false;
  } catch (err) {
    if (reqId !== state.seq.compare || el('compareModal').hidden) return;
    body.innerHTML = `<div class="empty-state">
      <p>暂时无法完成对照：${escapeHtml(err.message)}</p>
      <button class="btn btn-ghost" type="button" id="retryCompareBtn">重试对照</button>
    </div>`;
    el('retryCompareBtn').addEventListener('click', () => {
      el('compareModal').querySelector('.icon-close').focus();
      loadComparison(item);
    });
  }
}

async function runAnalyze() {
  const reqId = ++state.seq.analyze;
  const data = await apiPost('/api/analyze-kb', { notes: state.notes });
  if (reqId !== state.seq.analyze) return;
  state.profile = data.profile;
  renderProfile();
}

function renderCommandState() {
  const inSample = Boolean(state.sampleSession);
  const topic = state.sampleKbs.find((entry) => entry.id === state.activeSampleId && entry.question);
  const loading = state.feedFeedback?.kind === 'loading';
  const curated = inSample && topic && !state.livePreset;
  el('topicSection').hidden = !state.sampleKbs.some((entry) => entry.question);
  for (const button of el('topicButtons').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(inSample && button.dataset.topic === state.activeSampleId));
  }
  el('topicQuestion').textContent = inSample && topic ? topic.question : '';
  el('sourceTabs').hidden = Boolean(curated);
  const live = el('liveSampleBtn');
  live.hidden = !(inSample && topic && state.modeInfo?.mode === 'live');
  live.disabled = loading;
  live.textContent = state.livePreset ? '返回站内预设' : '按预设实时搜知乎';
  const start = el('startSampleBtn');
  start.hidden = inSample;
  start.disabled = !state.initialized || !state.sampleKbs.length;
  el('exitSampleBtn').hidden = !inSample;
  el('introDescription').textContent = inSample
    ? `正在体验「${state.sampleKbs.find((sample) => sample.id === state.activeSampleId)?.name || '内置示例'}」。这里的操作不会改动你的笔记。`
    : '打开就能看。选一个你正在纠结的问题，看笔记里缺了哪个视角。';

  const select = el('sampleKbSelect');
  if (select.options.length) {
    const currentIsOption = [...select.options].some((option) => option.value === state.activeSampleId);
    select.options[0].textContent = state.activeSampleId === 'custom-bootstrap' ? '我的知识库' : '选择示例库';
    select.value = currentIsOption ? state.activeSampleId : '';
  }
  const pickerLabel = el('samplePickerLabel');
  if (pickerLabel) {
    pickerLabel.textContent = state.activeSampleId === 'custom-bootstrap' || state.activeSampleId === 'obsidian' ? '知识库' : '示例库';
  }
  select.disabled = !state.initialized || Boolean(state.switchingObsidian);
  const btn = el('discoverBtn');
  btn.disabled = !state.initialized || loading;
  btn.textContent = loading && state.initialized ? '正在搜寻…' : inSample ? (state.livePreset ? '刷新实时推荐' : '重新生成示例推荐') : 'AI 替我搜今日新知';
  for (const id of ['openBootstrapBtn', 'openKbDrawerBtn', 'openAlgoDrawerBtn', 'modeBadgeBtn']) {
    el(id).disabled = !state.initialized;
  }
  for (const tab of el('sourceTabs').querySelectorAll('[data-source]')) {
    const selected = tab.dataset.source === state.sourceFilter;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-pressed', String(selected));
    tab.disabled = !state.initialized;
  }
}

function setFeedFeedback(kind, message = '') {
  state.feedFeedback = { kind, message };
  const feedback = el('feedFeedback');
  feedback.dataset.kind = kind;
  feedback.hidden = !message;
  el('feedStatusText').textContent = message;
  el('retryFeedBtn').hidden = kind !== 'error';
  el('feedList').setAttribute('aria-busy', String(kind === 'loading'));
  renderCommandState();
}

async function runDiscover({ refreshProfile = !state.profile } = {}) {
  if (!state.initialized) return false;
  const reqId = ++state.seq.discover;
  state.feedItems = [];
  state.feedLog = null;
  state.showAllFeed = false;
  renderFeed([]);
  el('feedAnnouncement').textContent = '';
  const inSample = Boolean(state.sampleSession);
  const topic = inSample && state.sampleKbs.find((entry) => entry.id === state.activeSampleId && entry.question);
  const livePreset = Boolean(topic && state.livePreset);
  setFeedFeedback('loading', livePreset ? '正在用预设问题检索实时内容…' : inSample ? '正在用示例笔记筛选新观点…' : '正在根据你的笔记检索与筛选，可能需要几秒…');
  try {
    if (refreshProfile) await runAnalyze();
    if (reqId !== state.seq.discover) return false;
    const data = await apiPost('/api/discover', {
      notes: livePreset ? topic.notes : state.notes,
      profile: livePreset ? null : state.profile,
      explorationLevel: state.explorationLevel,
      blockedTerms: state.blockedTerms,
      sourceFilter: state.sourceFilter,
      sampleMode: inSample && !livePreset,
      samplePresetId: topic?.id,
      livePreset,
      searchQuery: state.customSearchQuery || '',
      aiReview: true,
    });
    if (reqId !== state.seq.discover) return false;
    const items = data.items || [];
    if (livePreset && data.mode === 'demo') {
      setFeedFeedback('error', '实时来源暂不可用。可以重试，或返回站内预设继续阅读。');
      return false;
    }
    state.feedItems = livePreset ? items.filter((item) => item._sourceMode === 'live') : items;
    state.feedLog = { transparentLog: data.transparentLog, mode: data.mode, editorial: Boolean(topic && !livePreset) };
    renderFeed(state.feedItems);
    if (state.feedItems.length) {
      setFeedFeedback('success');
      el('feedAnnouncement').textContent = `推荐已更新，共 ${state.feedItems.length} 条新发现。`;
    } else {
      setFeedFeedback('empty', '当前条件下没有找到新内容。可以切换来源，或在「推荐规则」里提高探索激进度。');
    }
    return true;
  } catch (err) {
    if (reqId !== state.seq.discover) return false;
    setFeedFeedback('error', `暂时无法生成推荐：${err.message}。可以保留当前笔记直接重试。`);
    return false;
  }
}

function analyzeAndDiscover() {
  state.profile = null;
  return runDiscover({ refreshProfile: true });
}

const workspaceFields = [
  'activeSampleId', 'notes', 'profile', 'kbSearchQuery', 'explorationLevel', 'blockedTerms',
  'sourceFilter', 'livePreset', 'feedItems', 'feedLog', 'feedFeedback', 'showAllFeed',
];

function renderWorkspace() {
  el('kbSearchInput').value = state.kbSearchQuery;
  el('exploreSlider').value = state.explorationLevel;
  updateExploreLabel(state.explorationLevel);
  renderNotes();
  renderProfile();
  renderBlockedTerms();
  renderFeed(state.feedItems);
  renderCommandState();
}

function startSample(sampleId = DEFAULT_TOPIC_ID, { focus = true } = {}) {
  if (!state.initialized) return;
  const sample = state.sampleKbs.find((entry) => entry.id === sampleId) || state.sampleKbs[0];
  if (!sample) return;
  if (!state.sampleSession) {
    state.sampleSession = Object.fromEntries(workspaceFields.map((key) => [key, state[key]]));
  }
  Object.assign(state, {
    activeSampleId: sample.id,
    livePreset: false,
    notes: structuredClone(sample.notes),
    profile: null,
    kbSearchQuery: '',
    explorationLevel: 45,
    blockedTerms: [],
    sourceFilter: 'all',
    feedItems: [],
    feedLog: null,
    showAllFeed: false,
  });
  closeAllDrawers();
  renderWorkspace();
  if (focus) el('feedHeading').focus({ preventScroll: true });
  return analyzeAndDiscover();
}

function endSample(restoreFocus = true) {
  if (!state.sampleSession) return;
  const original = state.sampleSession;
  state.sampleSession = null;
  state.seq.discover += 1;
  state.seq.analyze += 1;
  Object.assign(state, original);
  renderWorkspace();
  el('feedAnnouncement').textContent = '';
  if (original.feedFeedback?.kind === 'loading') {
    void runDiscover();
  } else {
    setFeedFeedback(original.feedFeedback?.kind || 'ready', original.feedFeedback?.message || '');
  }
  if (restoreFocus) el('startSampleBtn').focus();
}

function renderModeModal() {
  const info = state.modeInfo;
  if (!info) return;
  const isLive = info.mode === 'live';
  const badge = el('modeBadgeBtn');
  badge.classList.toggle('is-live', isLive);
  el('modeBadgeText').textContent = isLive ? '知乎接口已配置' : '演示数据';

  el('modeModalBody').innerHTML = `
    <p><strong>${isLive ? '已配置知乎开放平台接口' : '未配置知乎接口，使用内置演示数据'}</strong>。内置示例不调用实时接口；个人推荐的实际来源查看结果上的数据标签。</p>
    <div class="cap-list">
      ${(info.capabilities || [])
        .map(
          (cap) => `
          <div class="cap-item">
            <div><strong>${escapeHtml(cap.name)}</strong>（${escapeHtml(cap.quota)}）</div>
            <div style="color:${cap.ready ? '#0d9488' : '#d97706'}">${cap.ready ? '● 已配置' : '○ 演示模式'}</div>
          </div>
        `,
        )
        .join('')}
    </div>
    ${!info.publicMode && !isLive ? `<p>本地如需接入知乎，请从开放平台申请 Access Secret，写入项目的 <code>.env.local</code> 后重启服务。</p>` : ''}
  `;
}

function bindModalsAndInputs() {
  document.addEventListener('keydown', handleOverlayKeys);
  el('startSampleBtn').addEventListener('click', () => startSample());
  el('topicButtons').addEventListener('click', (e) => {
    const button = e.target.closest('[data-topic]');
    if (button) void startSample(button.dataset.topic, { focus: false });
  });
  el('liveSampleBtn').addEventListener('click', () => {
    state.livePreset = !state.livePreset;
    state.sourceFilter = state.livePreset ? 'zhihu_search' : 'all';
    void runDiscover();
  });
  el('exitSampleBtn').addEventListener('click', () => endSample());
  el('retryFeedBtn').addEventListener('click', () => {
    el('feedHeading').focus();
    if (state.initialized) void runDiscover();
    else void init();
  });
  el('openBootstrapBtn').addEventListener('click', () => {
    el('bootstrapFeedback').hidden = true;
    el('bootStep2').hidden = true;
    el('bootstrapClarifyBtn').hidden = false;
    el('bootstrapSubmitBtn').textContent = '跳过追问，直接推帖';
    state.clarifyMessages = [];
    showModal('bootstrapModal', 'bootGoalInput');
  });
  el('bootstrapSampleBtn').addEventListener('click', () => {
    hideModal('bootstrapModal', false);
    startSample(state.sampleSession ? state.activeSampleId : DEFAULT_TOPIC_ID);
  });

  document.querySelectorAll('.inspire-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      el('bootGoalInput').value = chip.getAttribute('data-goal') || '';
      el('bootGoalInput').focus();
    });
  });

  el('bootstrapClarifyBtn').addEventListener('click', async () => {
    const goal = el('bootGoalInput').value.trim();
    const blocker = el('bootBlockerInput').value.trim();
    const feedback = el('bootstrapFeedback');
    const clarifyBtn = el('bootstrapClarifyBtn');
    if (!goal) {
      feedback.textContent = '请先输入或点选一个你最近想做的事情';
      feedback.hidden = false;
      el('bootGoalInput').focus();
      return;
    }

    clarifyBtn.disabled = true;
    clarifyBtn.textContent = 'AI 思考追问中…';
    feedback.hidden = true;
    const initialMsg = blocker ? `${goal}（当前卡点/基础：${blocker}）` : goal;
    state.clarifyMessages = [{ role: 'user', content: initialMsg }];

    try {
      const res = await apiPost('/api/clarify', {
        notes: state.notes,
        messages: state.clarifyMessages,
        sampleMode: false,
      });
      el('clarifyQuestionText').textContent = res.reply || '请补充你最想看哪类实操经验？';
      const optsBox = el('clarifyQuickOptions');
      optsBox.innerHTML = (res.quickOptions || [])
        .map((opt) => `<button type="button" class="inspire-chip clarify-opt">${escapeHtml(opt)}</button>`)
        .join('');
      optsBox.querySelectorAll('.clarify-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          el('clarifyAnswerInput').value = btn.textContent || '';
          el('clarifyAnswerInput').focus();
        });
      });
      el('bootStep2').hidden = false;
      clarifyBtn.hidden = true;
      el('bootstrapSubmitBtn').textContent = '确认需求 · AI 审稿推帖';
      el('clarifyAnswerInput').focus();
    } catch (err) {
      feedback.textContent = `暂时无法追问（${err.message}），可直接点击右侧生成推荐`;
      feedback.hidden = false;
    } finally {
      clarifyBtn.disabled = false;
      clarifyBtn.textContent = '让 AI 先追问聚焦';
    }
  });

  el('bootstrapForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const goal = el('bootGoalInput').value.trim();
    const blocker = el('bootBlockerInput').value.trim();
    const clarifyAns = el('clarifyAnswerInput').value.trim();
    const submit = el('bootstrapSubmitBtn');
    const feedback = el('bootstrapFeedback');
    if (!goal || submit.disabled) return;

    const reqId = ++state.seq.bootstrap;
    submit.disabled = true;
    submit.textContent = '正在建库并 AI 审稿…';
    feedback.textContent = clarifyAns
      ? '正在结合你的回答收敛需求，并让 AI 通读审稿知乎内容…'
      : '正在把你的目标和卡点整理成笔记…';
    feedback.hidden = false;
    try {
      let createdNotes = [];
      let refinedQuery = '';

      if (!el('bootStep2').hidden && clarifyAns) {
        const msgs = [
          ...(state.clarifyMessages || [{ role: 'user', content: goal }]),
          { role: 'user', content: clarifyAns },
        ];
        const clarifyData = await apiPost('/api/clarify', { notes: state.notes, messages: msgs, sampleMode: false });
        createdNotes = clarifyData.notes || [];
        refinedQuery = clarifyData.refinedQuery || '';
      } else {
        const data = await apiPost('/api/bootstrap-kb', { goal, blocker });
        createdNotes = data.notes || [];
        refinedQuery = blocker ? `${goal} ${blocker}` : goal;
      }

      if (reqId !== state.seq.bootstrap) return;
      hideModal('bootstrapModal', false);
      endSample(false);
      state.activeSampleId = 'custom-bootstrap';
      state.notes = createdNotes;
      state.customSearchQuery = refinedQuery;
      state.blockedTerms = [];
      state.kbSearchQuery = '';
      state.sourceFilter = 'all';
      saveLocalState();
      renderWorkspace();
      el('bootstrapForm').reset();
      el('bootStep2').hidden = true;
      const ok = await analyzeAndDiscover();
      if (ok) showToast(refinedQuery ? '已完成对话聚焦并经 AI 审稿推帖' : '已为你生成初始知识库，并搜出匹配新知');
    } catch (err) {
      if (reqId !== state.seq.bootstrap) return;
      feedback.textContent = `生成失败：${err.message}`;
      feedback.hidden = false;
    } finally {
      submit.disabled = false;
      submit.textContent = '生成并 AI 审稿推帖';
    }
  });

  el('openKbDrawerBtn').addEventListener('click', () => openDrawer('kbDrawer'));
  el('openAlgoDrawerBtn').addEventListener('click', () => openDrawer('algoDrawer'));
  el('drawerBackdrop').addEventListener('click', closeAllDrawers);
  document.querySelectorAll('[data-close-drawer]').forEach((btn) => {
    btn.addEventListener('click', closeAllDrawers);
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      hideModal(btn.getAttribute('data-close-modal'));
    });
  });

  for (const id of modalIds) {
    el(id).addEventListener('click', (event) => {
      if (event.target === el(id)) hideModal(id);
    });
  }
  el('modeBadgeBtn').addEventListener('click', () => showModal('modeModal'));
  el('openAddNoteBtn').addEventListener('click', () => showModal('addNoteModal', 'noteTitleInput'));
  el('fileImportBtn').addEventListener('click', () => el('fileImportInput').click());
  el('folderImportBtn').addEventListener('click', () => el('folderImportInput').click());

  el('addNoteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el('noteTitleInput').value.trim();
    const content = el('noteContentInput').value.trim();
    const tags = el('noteTagsInput').value
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!title || !content) return;

    state.notes.unshift({
      id: `note-${Date.now()}`,
      title,
      tags: tags.length ? tags : ['个人笔记'],
      content,
      updatedAt: new Date().toISOString().slice(0, 10),
    });
    el('addNoteForm').reset();
    hideModal('addNoteModal');
    saveLocalState();
    renderNotes();
    await analyzeAndDiscover();
    showToast('新笔记已入库');
  });

  const parseMarkdownMeta = (rawText, relPath) => {
    const text = String(rawText || '').replace(/^\uFEFF/, '');
    const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    const tags = [];
    let body = text;
    if (fmMatch) {
      const fm = fmMatch[1];
      body = text.slice(fmMatch[0].length);
      const inlineTags = fm.match(/^tags:\s*\[([^\]]*)\]/m);
      if (inlineTags) {
        for (const t of inlineTags[1].split(/[,，]/)) {
          const clean = t.trim().replace(/^["']|["']$/g, '');
          if (clean) tags.push(clean);
        }
      } else {
        const listMatch = fm.match(/^tags:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m);
        if (listMatch) {
          for (const line of listMatch[1].split(/\r?\n/)) {
            const item = line.replace(/^\s*-\s*/, '').trim().replace(/^["']|["']$/g, '');
            if (item) tags.push(item);
          }
        }
      }
    }
    if (!tags.length && relPath) {
      const folder = relPath.split('/')[0];
      if (folder && !folder.endsWith('.md')) tags.push(folder);
    }
    const cleanBody = body.replace(/!\[\[[^\]]+\]\]/g, '').replace(/\r?\n{3,}/g, '\n\n').trim();
    return {
      tags: tags.length ? [...new Set(tags)].slice(0, 5) : ['本地导入'],
      content: cleanBody.slice(0, 600),
    };
  };

  const isForbiddenRelPath = (rel) => {
    const parts = String(rel || '').split(/[\\/]+/);
    return parts.some((s) => s === '03-私密' || s.includes('私密') || s === '.obsidian' || s === '.agent' || s === '附件' || s === 'node_modules' || s === '.git');
  };

  const importFiles = async (fileList, { replaceSample = false } = {}) => {
    const files = [...fileList]
      .filter((f) => /\.(md|markdown|txt)$/i.test(f.name) && !isForbiddenRelPath(f.webkitRelativePath || f.name))
      .sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0))
      .slice(0, 50);
    if (!files.length) {
      showToast('未找到可导入的 .md 或 .txt 笔记文件');
      return;
    }
    const sampleSession = state.sampleSession;
    const activeSampleId = state.activeSampleId;
    const imports = [];
    try {
      for (const file of files) {
        const text = await file.text();
        const title = file.name.replace(/\.(md|markdown|txt)$/i, '');
        const { tags, content } = parseMarkdownMeta(text, file.webkitRelativePath || '');
        if (!content) continue;
        imports.push({
          id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title,
          tags,
          content,
          updatedAt: new Date(file.lastModified || Date.now()).toISOString().slice(0, 10),
        });
      }
    } catch {
      showToast('暂时无法读取选中的文件，请重新选择');
      return;
    }
    if (!imports.length) {
      showToast('选中的笔记内容为空');
      return;
    }
    if (sampleSession !== state.sampleSession || activeSampleId !== state.activeSampleId) return;
    if (replaceSample && state.sampleSession) {
      endSample(false);
      state.activeSampleId = 'custom-bootstrap';
      state.notes = imports;
    } else {
      state.notes.unshift(...imports);
    }
    saveLocalState();
    renderWorkspace();
    await analyzeAndDiscover();
    showToast(`成功导入 ${imports.length} 篇笔记`);
  };

  el('fileImportInput').addEventListener('change', (e) => {
    if (e.target.files?.length) importFiles(e.target.files);
    e.target.value = '';
  });

  el('folderImportInput').addEventListener('change', (e) => {
    if (e.target.files?.length) importFiles(e.target.files, { replaceSample: true });
    e.target.value = '';
  });

  const dropZone = el('dropZone');
  dropZone.addEventListener('click', () => el('fileImportInput').click());
  dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el('fileImportInput').click();
    }
  });
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) importFiles(e.dataTransfer.files);
  });

  el('exportKbBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.notes, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `zhiradar-kb-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  const addFocus = () => {
    const val = el('newFocusInput').value.trim();
    if (!val || !state.profile) return;
    if (!state.profile.focusing.some((x) => x.label === val)) {
      state.profile.focusing.unshift({
        label: val,
        enabled: true,
        weight: 2,
        reason: '你手动添加的关注词',
      });
    }
    el('newFocusInput').value = '';
    renderProfile();
  };
  el('addFocusBtn').addEventListener('click', addFocus);
  el('newFocusInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addFocus();
    }
  });

  const addBlocked = async () => {
    const val = el('blockedInput').value.trim();
    if (!val) return;
    if (!state.blockedTerms.includes(val)) {
      state.blockedTerms.push(val);
    }
    el('blockedInput').value = '';
    saveLocalState();
    renderBlockedTerms();
    await runDiscover();
  };
  el('addBlockedBtn').addEventListener('click', addBlocked);
  el('blockedInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addBlocked();
    }
  });

  el('exploreSlider').addEventListener('input', (e) => {
    state.explorationLevel = Number(e.target.value);
    updateExploreLabel(state.explorationLevel);
    saveLocalState();
  });

  el('reanalyzeBtn').addEventListener('click', async () => {
    try {
      await runAnalyze();
      showToast('已按当前知识库重新提炼画像');
    } catch (err) {
      showToast(`暂时无法提炼画像：${err.message}`);
    }
  });

  el('discoverBtn').addEventListener('click', () => runDiscover());
  el('applyAlgoBtn').addEventListener('click', async () => {
    closeAllDrawers();
    await runDiscover();
  });

  el('expandFeedBtn').addEventListener('click', () => {
    state.showAllFeed = true;
    renderFeed(state.feedItems);
    (el('feedList').querySelectorAll('.feed-card')[INITIAL_FEED_LIMIT]?.querySelector('.feed-title a, .feed-actions button')
      || el('feedHeading')).focus();
  });

  el('sourceTabs').querySelectorAll('.tab-btn').forEach((tab) => {
    tab.addEventListener('click', () => {
      const nextSource = tab.dataset.source || 'all';
      if (state.sourceFilter === nextSource && state.feedFeedback?.kind === 'loading') return;
      state.sourceFilter = nextSource;
      void runDiscover();
    });
  });

  el('compareSaveBtn').addEventListener('click', async () => {
    const item = state.currentCompareItem;
    if (item) {
      hideModal('compareModal', false);
      el('feedHeading').focus();
      await saveItemToKnowledgeBase(item);
    }
  });

  el('kbSearchInput').addEventListener('input', (e) => {
    state.kbSearchQuery = e.target.value;
    renderNotes();
  });

  el('sampleKbSelect').addEventListener('change', async (e) => {
    const val = e.target.value;
    if (val !== 'obsidian') {
      if (val) startSample(val);
      return;
    }
    endSample(false);
    state.switchingObsidian = true;
    renderCommandState();
    try {
      await loadRealObsidianNotes();
      renderWorkspace();
      await analyzeAndDiscover();
      showToast(`已切换为你的 Obsidian（${state.notes.length} 篇）`);
    } catch (err) {
      showToast(`暂时无法读取 Obsidian：${err.message}`);
    } finally {
      state.switchingObsidian = false;
      renderCommandState();
    }
  });
}

async function loadRealObsidianNotes() {
  const data = await requestJson('/api/obsidian/notes');
  state.activeSampleId = 'obsidian';
  state.notes = data.notes || [];
  saveLocalState();
}

async function init() {
  setFeedFeedback('loading', '正在加载知界雷达…');
  try {
    const data = await requestJson('/api/status', {}, 12_000);
    state.modeInfo = data;
    state.sampleKbs = data.sampleKbs || [];
    el('topicButtons').innerHTML = state.sampleKbs.filter((sample) => sample.question).map((sample) =>
      `<button class="topic-btn" type="button" data-topic="${escapeHtml(sample.id)}" aria-pressed="false">${escapeHtml(sample.name)}</button>`
    ).join('');
    state.obsidianAvailable = Boolean(data.obsidianAvailable);
    const options = ['<option value="" hidden>选择示例库</option>'];
    if (state.obsidianAvailable) {
      options.push('<option value="obsidian">我的 Obsidian</option>');
    }
    options.push(
      ...state.sampleKbs.map((kb) => `<option value="${escapeHtml(kb.id)}">${escapeHtml(kb.name)}</option>`),
    );
    el('sampleKbSelect').innerHTML = options.join('');

    const saved = loadLocalState();
    const hasSaved = saved?.initialized && Array.isArray(saved.notes);
    state.explorationLevel = hasSaved ? saved.explorationLevel ?? 45 : 45;
    state.blockedTerms = hasSaved ? saved.blockedTerms || [] : [];
    const shouldAutoUseObsidian = state.obsidianAvailable && (!hasSaved || saved.activeSampleId === 'obsidian');

    if (shouldAutoUseObsidian) {
      try {
        await loadRealObsidianNotes();
      } catch (err) {
        if (hasSaved) {
          state.activeSampleId = saved.activeSampleId || DEFAULT_SAMPLE_ID;
          state.notes = saved.notes;
        }
        showToast(`暂时无法读取 Obsidian：${err.message}`);
      }
    } else if (hasSaved) {
      state.activeSampleId = saved.activeSampleId || DEFAULT_SAMPLE_ID;
      state.notes = saved.notes;
    } else if (!data.publicMode) {
      const defaultSample = state.sampleKbs.find((sample) => sample.id === DEFAULT_SAMPLE_ID) || state.sampleKbs[0];
      state.activeSampleId = defaultSample?.id || '';
      state.notes = structuredClone(defaultSample?.notes || []);
    } else {
      state.activeSampleId = '';
      state.notes = [];
    }

    state.initialized = true;
    renderModeModal();
    renderWorkspace();
    if (data.publicMode && !hasSaved) {
      setFeedFeedback('ready', '可以选择预设主题，或用「输入困惑」开始自己的笔记。');
      await startSample(DEFAULT_TOPIC_ID, { focus: false });
    } else {
      await analyzeAndDiscover();
    }
  } catch (err) {
    setFeedFeedback('error', `暂时无法加载知界雷达：${err.message}`);
  }
}

bindModalsAndInputs();

init();
