import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SAMPLE_KBS } from '../src/demo-data.js';
import { mapHotItem, mapSearchItem, parseZhidaFields } from '../src/zhihu-adapter.js';
import { loadObsidianNotes } from '../src/obsidian-loader.js';
import {
  analyzeKnowledgeBase,
  bootstrapKnowledgeBase,
  clarifyUserNeed,
  compareWithKnowledgeBase,
  discoverIncremental,
} from '../src/discovery-engine.js';
import { createAppServer } from '../server.js';

// 单元测试强制隔离真实密钥，确保确定性且不消耗每日真实 API 配额
delete process.env.ZHIHU_ACCESS_SECRET;
delete process.env.ZHIHU_API_KEY;
delete process.env.LLM_API_KEY;
delete process.env.LLM_API_BASE;
delete process.env.LLM_FALLBACK_API_KEY;
delete process.env.LLM_FALLBACK_API_BASE;

test('analyzeKnowledgeBase 能提炼掌握、追问与盲区标签', () => {
  const notes = SAMPLE_KBS[0].notes;
  const profile = analyzeKnowledgeBase(notes);
  assert.equal(profile.noteCount, notes.length);
  assert.ok(profile.mastered.length >= 1);
  assert.ok(profile.focusing.length >= 1);
  assert.ok(profile.blindSpots.length >= 1);
  assert.ok(profile.plannedQueries.zhihuSearch.length > 0);
});

test('discoverIncremental 尊重屏蔽词与去重并生成笔记关联理由', async () => {
  const notes = SAMPLE_KBS[0].notes;
  const res = await discoverIncremental({
    notes,
    blockedTerms: ['反推荐'],
    explorationLevel: 50,
  });
  assert.equal(res.mode, 'demo');
  assert.ok(res.items.length > 0);
  assert.ok(res.items.every((item) => !item.title.includes('反推荐')));
  assert.ok(res.items.every((item) => typeof item.whyRecommend === 'string' && item.whyRecommend.includes('关联') || item.whyRecommend.includes('交集') || item.whyRecommend.includes('延伸')));
});

test('compareWithKnowledgeBase 返回完整结构化对照', async () => {
  const notes = SAMPLE_KBS[0].notes;
  const res = await discoverIncremental({ notes });
  const target = res.items[0];
  const cmp = await compareWithKnowledgeBase({ item: target, notes });
  assert.ok(cmp.consensus.length > 5);
  assert.ok(cmp.conflict.length > 5);
  assert.ok(cmp.blindSpotFilled.length > 5);
  assert.ok(cmp.nextAction.length > 5);
  assert.ok(cmp.anchorNoteTitle.length > 0);
});

test('HTTP 服务端到端接口返回 200', async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const statusRes = await fetch(`${base}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.ok(Array.isArray(statusJson.sampleKbs));

    const discRes = await fetch(`${base}/api/discover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes: SAMPLE_KBS[1].notes, explorationLevel: 60 }),
    });
    assert.equal(discRes.status, 200);
    const discJson = await discRes.json();
    assert.equal(discJson.ok, true);
    assert.ok(discJson.items.length > 0);

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('知界雷达'));

    const travRes = await fetch(`${base}/../package.json`);
    assert.ok(travRes.status === 403 || travRes.status === 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('explorationLevel=0 保持为 0 且零重合笔记不强行关联', async () => {
  const zeroMatchNotes = [
    {
      id: 'n-z1',
      title: '量子拓扑材料笔记',
      tags: ['超导', '拓扑绝缘体'],
      content: '完全与互联网产品无关的凝聚态物理笔记。',
    },
  ];
  const res = await discoverIncremental({
    notes: zeroMatchNotes,
    explorationLevel: 0,
  });
  assert.equal(res.transparentLog.explorationLevel, 0);
  assert.ok(res.items.every((item) => item.anchorNoteTitle !== '量子拓扑材料笔记'));
  const cmp = await compareWithKnowledgeBase({ item: res.items[0], notes: zeroMatchNotes });
  assert.ok(cmp.anchorNoteTitle.includes('暂无直接命中'));
});

test('官方适配器能正确清洗 <em> 标签、映射权威度与提取精选评论', () => {
  const mapped = mapSearchItem(
    {
      Title: '<em>RAG</em> 评测方法综述',
      ContentID: '123456',
      ContentText: '本文介绍了 <em>RAGAS</em> 框架与评测指标。',
      Url: 'https://zhuanlan.zhihu.com/p/123456',
      VoteUpCount: 128,
      CommentCount: 15,
      AuthorName: '张三',
      AuthorityLevel: '3',
      EditTime: 1710000000,
      CommentInfoList: [{ Content: '实测建议补充 <em>人工抽检</em>。' }],
    },
    'zhihu_search',
  );
  assert.equal(mapped.title, 'RAG 评测方法综述');
  assert.ok(!mapped.summary.includes('<em>'));
  assert.equal(mapped.metrics.authority, 0.9);
  assert.ok(mapped.counterView.includes('人工抽检'));

  const hot = mapHotItem({
    Title: '如何评价某热榜议题',
    Url: 'https://www.zhihu.com/question/999',
    Summary: '热榜摘要',
  });
  assert.equal(hot.sourceType, 'zhihu_hot');
  assert.equal(hot.title, '如何评价某热榜议题');
});

test('Obsidian 加载器绝对跳过 03-私密 与 .obsidian 并解析 tags', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiradar-obs-'));
  try {
    fs.mkdirSync(path.join(tmp, '01-自媒体'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '03-私密'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.obsidian'), { recursive: true });

    fs.writeFileSync(
      path.join(tmp, '01-自媒体', '口播测试.md'),
      '---\ndate: 2026-12-01\ntags:\n  - 小红书\n  - AI教育\n---\n\n这是公开的自媒体口播笔记正文。',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmp, '03-私密', '绝对不能读.md'),
      '私密日记内容，绝不能被读取。',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmp, '.obsidian', '配置.md'),
      '内部配置，绝不能被读取。',
      'utf8',
    );

    const { totalCount, notes } = loadObsidianNotes(tmp, 20);
    assert.equal(totalCount, 1);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, '口播测试');
    assert.ok(notes[0].tags.includes('小红书'));
    assert.ok(notes[0].tags.includes('AI教育'));
    assert.ok(notes.every((n) => !String(n.sourcePath).includes('03-私密')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('bootstrapKnowledgeBase 能把自然语言目标转成结构化初始笔记', () => {
  const notes = bootstrapKnowledgeBase({
    goal: '从零做一个 AI 小红书账号',
    blocker: '不知道怎么起号和提高完播率',
  });
  assert.equal(notes.length, 2);
  assert.ok(notes[0].title.includes('小红书'));
  assert.ok(notes[0].tags.length >= 1);
  assert.ok(notes[1].title.includes('卡点'));
});

test('PUBLIC_MODE=true 严格隔离 Obsidian 接口', async () => {
  const prevPublic = process.env.PUBLIC_MODE;
  process.env.PUBLIC_MODE = 'true';
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const statusJson = await (await fetch(`${base}/api/status`)).json();
    assert.equal(statusJson.publicMode, true);
    assert.equal(statusJson.obsidianAvailable, false);

    const obsRes = await fetch(`${base}/api/obsidian/notes`);
    assert.equal(obsRes.status, 403);
  } finally {
    if (prevPublic === undefined) delete process.env.PUBLIC_MODE;
    else process.env.PUBLIC_MODE = prevPublic;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('parseZhidaFields 兼容混杂 Markdown 与自然语言分段输出', () => {
  const fromMixed = parseZhidaFields('分析结果如下：\n```json\n{"consensus":"共识A","conflict":"冲突B","blindSpotFilled":"盲区C","nextAction":"建议D"}\n```');
  assert.equal(fromMixed?.consensus, '共识A');
  assert.equal(fromMixed?.conflict, '冲突B');

  const fromSections = parseZhidaFields('一、核心共识\n内容A\n\n二、冲突提醒\n内容B\n\n三、盲区补充\n内容C\n\n四、下一步\n内容D');
  assert.ok(fromSections?.consensus.includes('内容A'));
  assert.ok(fromSections?.conflict.includes('内容B'));
  assert.ok(fromSections?.blindSpotFilled.includes('内容C'));
  assert.ok(fromSections?.nextAction.includes('内容D'));

  const fromText = parseZhidaFields('第一段共识内容说明，长度足够长，没有小标题的完整分析内容。');
  assert.ok(fromText?.blindSpotFilled.includes('第一段'));
});

test('clarifyUserNeed 支持两轮对话澄清并收敛出检索词与初始笔记', async () => {
  const round1 = await clarifyUserNeed({
    notes: [],
    messages: [{ role: 'user', content: '我想做一个帮大学生复盘错题的AI工具' }],
    sampleMode: true,
  });
  assert.equal(round1.ready, false);
  assert.ok(round1.reply.length > 5);
  assert.ok(Array.isArray(round1.quickOptions) && round1.quickOptions.length >= 2);

  const round2 = await clarifyUserNeed({
    notes: [],
    messages: [
      { role: 'user', content: '我想做一个帮大学生复盘错题的AI工具' },
      { role: 'user', content: '聚焦校园社群冷启动与第一批真实用户' },
    ],
    sampleMode: true,
  });
  assert.equal(round2.ready, true);
  assert.ok(Array.isArray(round2.notes) && round2.notes.length >= 1);
  assert.ok(round2.refinedQuery.includes('校园社群冷启动'));
});
