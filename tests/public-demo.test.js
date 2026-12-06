import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createAppServer } from '../server.js';

const SOURCES = ['zhihuSearch', 'webSearch', 'zhihuHot'];
const ENV_KEYS = [
  'PUBLIC_MODE', 'OBSIDIAN_VAULT_PATH',
  'ZHIHU_API_BASE', 'ZHIHU_ACCESS_SECRET', 'ZHIHU_API_KEY',
  'LLM_API_BASE', 'LLM_API_KEY',
];

async function withDemoEnv(syntheticOverrides, run) {
  const previous = ENV_KEYS.map((key) => [key, process.env[key]]);
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, { PUBLIC_MODE: 'true', ...syntheticOverrides });
  try {
    return await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function withServer(server, run) {
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run(base);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((err) => err ? reject(err) : resolve()));
  }
}

async function json(base, pathname, body) {
  const response = await fetch(base + pathname, {
    signal: AbortSignal.timeout(5000),
    ...(body === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const payload = await response.json();
  assert.equal(response.status, 200, `${pathname}: ${payload.error ?? response.statusText}`);
  assert.equal(payload.ok, true, pathname);
  return payload;
}

function assertComparison(comparison, mode, reason) {
  assert.equal(comparison.mode, mode);
  assert.equal(comparison.fallbackReason, reason);
  for (const key of ['anchorNoteTitle', 'consensus', 'conflict', 'blindSpotFilled', 'nextAction', 'traceableSource']) {
    assert.equal(typeof comparison[key], 'string', key);
    assert.ok(comparison[key].trim(), key);
  }
  if (mode === 'demo') assert.doesNotMatch(comparison.traceableSource, /实时分析/);
}

function assertDemoFeed(feed, reason) {
  assert.equal(feed.mode, 'demo');
  assert.ok(feed.items.length > 0);
  assert.equal(feed.transparentLog.returnedCount, feed.items.length);
  for (const source of SOURCES) {
    assert.equal(feed.sourceModes[source], 'demo');
    assert.equal(feed.sourceStates[source].mode, 'demo');
    assert.equal(feed.sourceStates[source].reason, reason);
  }
  assert.ok(feed.items.every((item) => item._sourceMode === 'demo' && item.whyRecommend?.trim()));
}

function upstreamFixture(requests, { emptySearch = false } = {}) {
  return createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    requests.push(pathname);
    req.resume();
    if (pathname === '/api/v1/content/zhihu_search') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Code: 0, Data: { Items: emptySearch ? [] : [{
        ContentID: 'qa-loopback',
        Title: 'RAG 评估：如何用真实问题完善测试集',
        ContentText: '补充 RAG 评估集中的误召回和不完整引用案例。',
        AuthorName: '测试来源',
        Url: 'https://example.com/qa-rag',
        VoteUpCount: 10,
        AuthorityLevel: '3',
        EditTime: 1710000000,
      }] } }));
      return;
    }
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ Message: 'QA fixture: upstream temporarily unavailable' }));
  });
}

test('匿名评审可直接用公开示例获取有出处的推荐和对照，无密钥时说明是演示', async () => {
  await withDemoEnv({}, () => withServer(createAppServer(), async (base) => {
    const page = await fetch(base, { signal: AbortSignal.timeout(5000) });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>[^<]*知界雷达/);
    const status = await json(base, '/api/status');
    assert.equal(status.publicMode, true);
    assert.equal(status.obsidianAvailable, false);
    assert.equal(status.mode, 'demo');
    const { notes } = status.sampleKbs[0];
    assert.ok(notes.length > 0);
    const { profile } = await json(base, '/api/analyze-kb', { notes });
    assert.equal(profile.noteCount, notes.length);
    const feed = await json(base, '/api/discover', { notes, profile });
    assertDemoFeed(feed, 'not_configured');
    const anchorTitles = new Set(notes.map((note) => note.title));
    const anchored = feed.items.find((item) => anchorTitles.has(item.anchorNoteTitle));
    assert.ok(anchored, 'at least one recommendation should point to a sample note');
    const { comparison } = await json(base, '/api/compare', { notes, item: anchored });
    assertComparison(comparison, 'demo', 'not_configured');
    assert.equal(comparison.anchorNoteTitle, anchored.anchorNoteTitle);
    assert.equal(comparison.anchorNoteId, anchored.anchorNoteId);
    assert.ok(notes.some((note) => note.id === anchored.anchorNoteId));
  }));
});

test('指定示例始终使用本地数据，即使已配置知乎与可选增强也不发起上游请求', async () => {
  const requests = [];
  await withServer(upstreamFixture(requests), (upstream) =>
    withDemoEnv({
      ZHIHU_API_BASE: upstream, ZHIHU_ACCESS_SECRET: 'local-test-token',
      LLM_API_BASE: upstream, LLM_API_KEY: 'local-test-llm-token',
    }, () => withServer(createAppServer(), async (base) => {
      const status = await json(base, '/api/status');
      const { notes } = status.sampleKbs[0];
      const feed = await json(base, '/api/discover', { notes, sampleMode: true });
      assertDemoFeed(feed, 'sample_mode');
      const nextFeed = await json(base, '/api/discover', { notes, sampleMode: true });
      assert.deepEqual(nextFeed.items.map((item) => item.id), feed.items.map((item) => item.id));
      const anchored = feed.items.find((item) => notes.some((note) => note.title === item.anchorNoteTitle));
      assert.ok(anchored, 'the bypass must cover a note match that would otherwise allow optional LLM enhancement');
      const { comparison } = await json(base, '/api/compare', {
        notes, item: anchored, sampleMode: true, allowLlmEnhance: true,
      });
      assertComparison(comparison, 'demo', 'sample_mode');
      assert.notEqual(comparison.llmEnhanced, true);
      assert.deepEqual(requests, []);
    })));
});

test('部分来源失败时，真实与演示内容各自标明，直答失败也不伪装成实时', async () => {
  const requests = [];
  await withServer(upstreamFixture(requests), (upstream) =>
    withDemoEnv({ ZHIHU_API_BASE: upstream, ZHIHU_ACCESS_SECRET: 'local-test-token' }, () =>
      withServer(createAppServer(), async (base) => {
        const notes = [{
          id: 'qa-rag', title: 'RAG 评估集笔记', tags: ['RAG', '误召回'],
          content: '我想用真实问题完善测试集，尤其关注不完整引用案例。',
        }];
        const profile = {
          focusing: [{ label: '真实问题完善测试集', enabled: true }],
          blindSpots: [{ label: '不完整引用案例', enabled: true }],
          mastered: [],
        };
        const feed = await json(base, '/api/discover', { notes, profile, explorationLevel: 80 });
        assert.equal(feed.mode, 'mixed');
        assert.deepEqual(feed.sourceModes, { zhihuSearch: 'live', webSearch: 'demo', zhihuHot: 'demo' });
        assert.equal(feed.sourceStates.zhihuSearch.reason, null);
        assert.equal(feed.sourceStates.webSearch.reason, 'upstream_error');
        assert.equal(feed.sourceStates.zhihuHot.reason, 'upstream_error');
        const live = feed.items.find((item) => item.id === 'zhihu_search-qa-loopback');
        assert.equal(live?._sourceMode, 'live');
        assert.ok(feed.items.some((item) => item._sourceMode === 'demo'));
        const { comparison } = await json(base, '/api/compare', { notes, item: live });
        assertComparison(comparison, 'demo', 'upstream_error');
      })));
});

test('查看单个来源只查询该来源，其他来源不作为演示降级显示', async () => {
  const requests = [];
  await withServer(upstreamFixture(requests), (upstream) =>
    withDemoEnv({ ZHIHU_API_BASE: upstream, ZHIHU_ACCESS_SECRET: 'local-test-token' }, () =>
      withServer(createAppServer(), async (base) => {
        const status = await json(base, '/api/status');
        const { notes } = status.sampleKbs[0];
        const feed = await json(base, '/api/discover', { notes, sourceFilter: 'zhihu_search', aiReview: false });
        assert.equal(feed.mode, 'live');
        assert.equal(feed.sourceModes.webSearch, 'not_requested');
        assert.equal(feed.sourceModes.zhihuHot, 'not_requested');
        assert.deepEqual(Object.keys(feed.sourceStates), ['zhihuSearch']);
        assert.ok(feed.items.length > 0);
        assert.ok(feed.items.every((item) => item.sourceType === 'zhihu_search' && item._sourceMode === 'live'));
        assert.deepEqual(requests, ['/api/v1/content/zhihu_search']);
      })));
});

test('实时来源查无结果时保持空列表，而非用演示条目冒充命中', async () => {
  const requests = [];
  await withServer(upstreamFixture(requests, { emptySearch: true }), (upstream) =>
    withDemoEnv({ ZHIHU_API_BASE: upstream, ZHIHU_ACCESS_SECRET: 'local-test-token' }, () =>
      withServer(createAppServer(), async (base) => {
        const feed = await json(base, '/api/discover', { sourceFilter: 'zhihu_search' });
        assert.equal(feed.mode, 'live');
        assert.deepEqual(feed.sourceStates.zhihuSearch, { mode: 'live', reason: null });
        assert.deepEqual(feed.items, []);
        assert.equal(feed.transparentLog.returnedCount, 0);
      })));
});



test('六类公开专题只返回原创预设、每条可定位笔记且不调用上游', async () => {
  const requests = [];
  await withServer(upstreamFixture(requests), async (upstream) => {
    await withDemoEnv({ ZHIHU_API_BASE: upstream, ZHIHU_ACCESS_SECRET: 'mock-only' }, async () => {
      await withServer(createAppServer(), async (base) => {
        const { sampleKbs } = await json(base, '/api/status');
        const topics = sampleKbs.filter((sample) => sample.question);
        assert.equal(topics.length, 6);
        for (const topic of topics) {
          const payload = await json(base, '/api/discover', { sampleMode: true, samplePresetId: topic.id, notes: topic.notes });
          assert.equal(payload.sourceStates.editorial.reason, 'preset_editorial');
          assert.equal(payload.items.length, 2);
          assert.ok(payload.items.every((card) => card.sourceType === 'editorial' && !card.url && !card.metrics && card.anchorNoteId === topic.notes[0].id));
          const { comparison } = await json(base, '/api/compare', { sampleMode: true, item: payload.items[0], notes: topic.notes });
          assertComparison(comparison, 'demo', 'sample_mode');
          assert.equal(comparison.nextAction, payload.items[0].nextAction);
        }
      });
    });
  });
  assert.deepEqual(requests, []);
});
