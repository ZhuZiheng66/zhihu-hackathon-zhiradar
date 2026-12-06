# 知界雷达（ZhiRadar）项目状态页

> **唯一项目目录**：`C:\Users\Administrator\.gemini\antigravity\scratch\zhihu-hackathon-ritui`  
> **所属赛事**：知乎黑客松 S3｜湾区共创季（赛道 01：社区 × 知识发现）  
> **当前阶段**：可交互雏形 MVP 已完成并通过验收（2026-12-01）  
> **线上隔离红线**：全新独立项目，与线上旧 `ritui` 服务完全物理隔离。

---

## 一、核心定位

**用个人知识库 + AI 取代平台黑盒推荐算法**：
1. 导入/粘贴个人笔记 → AI 提炼透明认知画像（已掌握 / 正在追问 / 认知盲区）与可控检索计划；
2. 并发联动知乎搜索、知乎热榜、全网搜索（未接 Key 时自动走高质量演示沙盒数据）；
3. 返回增量推荐卡片，每条明确解释「为什么推给你（关联到哪篇已有笔记）」，支持「直答对照拆解」与「一键收入知识库」闭环。

## 二、运行与测试

- 启动服务：`node server.js`（默认 `http://127.0.0.1:3088`）
- 运行测试：`node --test`（最近一次全量 6/6 通过）

## 三、已完成与下一步

- [x] 初始化零依赖 Node 22 ESM 骨架（原生兼容知乎 AiWorks 无状态部署）
- [x] 完成后端透明增量发现引擎与知乎四能力接口适配器（已对齐官方 `developer.zhihu.com` HTTP 契约，热榜内置 5 分钟缓存）
- [x] 完成前端三栏工作台并已大瘦身重构为「单栏居中极简晨报风」（知识库与推荐规则收进右侧抽屉，首屏默认精选 5 条）
- [x] 自动化测试（6/6 通过）、`gpt-6.2-sol` 守门员审查与阻断项修复、浏览器端到端验收通过
- [x] 已通过 `ego-browser` 在知乎开放平台个人中心申请 Access Secret 并静默写入 `.env.local`（`ZHIHU_ACCESS_SECRET`），接通真实知乎数据
- [x] 已将 2026-12-01 开发实录与小红书选题沉淀至 Obsidian 活跃素材库（`02-素材库/2026-12-01_知乎黑客松S3_知界雷达开发实录.md`）
- [x] 已接入本机真实活跃 Obsidian 知识库（自动读取最近 60 篇非私密笔记，代码硬锁跳过 `03-私密` 等目录，支持一键收藏写回 Obsidian），单测 9/9 通过
- [x] 新增「30 秒引导建库」冷启动流程 + `PUBLIC_MODE` 公网隐私隔离与 IP 限流保护（已通过临时公网隧道验证可用）
- [x] 2026-12-03 已完成首尔云端服务部署（`site-zhihu-radar.service` active，端口 `3088`，`PUBLIC_MODE=true`，一键脚本 `deploy/deploy-site-d.ps1`，Caddy 配置 `radar.ziheng.site`）
- [x] 2026-12-03 10:47（Asia/Shanghai）已在 DNSPod 添加 `radar` A 记录 `43.155.206.67`（TTL 600，默认线路），公网 DNS 已生效，Let’s Encrypt 证书签发成功，`https://radar.ziheng.site` 首页与 `/api/status` 均返回 200（`ok:true`，`mode:live`，`publicMode:true`）
- [x] 2026-12-06 深夜接入独立高速模型（`gpt-6.2-sol` 主通道 + DeepSeek 官方 `deepseek-chat` 自动备用通道 + 公网每日 120 次全局封顶保护）并上线 `https://radar.ziheng.site`：线上实测满血跑通「真 AI 读笔记定搜词（`aiPlannedQuery: true`）+ 真 AI 审稿官逐篇把关（`aiReviewed: true`）」
- [x] 2026-12-06 已推送开源仓库 `https://github.com/ZhuZiheng66/zhihu-hackathon-zhiradar`（严格排除 `.env.local`）
- [x] 2026-12-06 已生成并完善《产品说明计划书》（`PRODUCT_PROPOSAL.md`）
- [ ] 今天上午（12 月 7 日 10:00 前）在知乎黑客松页面填入线上体验链接、GitHub 仓库链接与计划书完成提交
