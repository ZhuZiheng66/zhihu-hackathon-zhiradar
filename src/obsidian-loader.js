/**
 * 知界雷达 · Obsidian 知识库安全加载与写回模块
 * 严格隐私红线：强制跳过任何包含 03-私密 / 私密 / .obsidian / .agent / 附件 / 99_旧库归档 的路径。
 */

import fs from 'node:fs';
import path from 'node:path';

const FORBIDDEN_SEGMENTS = new Set([
  '03-私密',
  '.obsidian',
  '.agent',
  '附件',
  '99_旧库归档',
  'node_modules',
  '.git',
]);

export function isForbiddenPath(targetPath) {
  const parts = String(targetPath || '').split(/[\\/]+/);
  return parts.some((seg) => FORBIDDEN_SEGMENTS.has(seg) || seg.includes('私密') || seg.startsWith('99_旧库归档'));
}

function parseFrontmatterAndBody(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const tags = [];
  let date = '';
  let body = text;

  if (fmMatch) {
    const fm = fmMatch[1];
    body = text.slice(fmMatch[0].length);

    const dateMatch = fm.match(/^date:\s*["']?([0-9-]+)["']?/m);
    if (dateMatch) date = dateMatch[1];

    // 支持 inline tags: [a, b] 或多行 - tag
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

  // 清洗图片嵌入和多余空行，截取前 600 字以控制传输体积
  const cleanedBody = body
    .replace(/!\[\[[^\]]+\]\]/g, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\r?\n{3,}/g, '\n\n')
    .trim();

  return {
    tags,
    date,
    content: cleanedBody.length > 600 ? `${cleanedBody.slice(0, 599)}…` : cleanedBody,
  };
}

function inferFolderTag(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (norm.startsWith('01-自媒体/')) return '自媒体口播';
  if (norm.startsWith('04-家长社群与经验沉淀/')) return '家长教育沟通';
  if (norm.startsWith('02-素材库/')) return '知识库素材';
  return '';
}

function walkMarkdownFiles(rootDir, currentDir, results) {
  let entries;
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = path.relative(rootDir, fullPath);
    if (isForbiddenPath(relPath) || isForbiddenPath(entry.name)) {
      continue;
    }
    if (entry.isDirectory()) {
      walkMarkdownFiles(rootDir, fullPath, results);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      try {
        const stat = fs.statSync(fullPath);
        results.push({ fullPath, relPath, mtimeMs: stat.mtimeMs });
      } catch {
        // 忽略无法读取的文件
      }
    }
  }
}

export function loadObsidianNotes(vaultPath, maxNotes = 60) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return { totalCount: 0, notes: [] };
  }

  const files = [];
  walkMarkdownFiles(vaultPath, vaultPath, files);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const selected = files.slice(0, Math.max(1, Number(maxNotes) || 60));
  const notes = [];

  for (const file of selected) {
    try {
      const raw = fs.readFileSync(file.fullPath, 'utf8');
      const { tags, date, content } = parseFrontmatterAndBody(raw);
      if (!content) continue;

      const folderTag = inferFolderTag(file.relPath);
      const mergedTags = [...new Set([...(folderTag ? [folderTag] : []), ...tags])].slice(0, 6);
      const title = path.basename(file.relPath, '.md');
      const updatedAt = date || new Date(file.mtimeMs).toISOString().slice(0, 10);

      notes.push({
        id: `obs-${Buffer.from(file.relPath, 'utf8').toString('base64url').slice(0, 24)}`,
        title,
        tags: mergedTags.length ? mergedTags : ['Obsidian笔记'],
        content,
        updatedAt,
        sourcePath: file.relPath.replace(/\\/g, '/'),
      });
    } catch {
      // 跳过异常文件
    }
  }

  return { totalCount: files.length, notes };
}

export function saveNoteToObsidian(vaultPath, note) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    throw new Error('未配置有效的 Obsidian 知识库路径');
  }
  if (!note || !note.title) {
    throw new Error('缺少笔记标题');
  }

  const targetDir = path.join(vaultPath, '02-素材库', '知界雷达收藏');
  if (isForbiddenPath(targetDir)) {
    throw new Error('目标路径受隐私策略禁止');
  }
  fs.mkdirSync(targetDir, { recursive: true });

  const today = new Date().toISOString().slice(0, 10);
  const safeTitle = String(note.title)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || '未命名收藏';

  let filename = `${today}_${safeTitle}.md`;
  let fullPath = path.join(targetDir, filename);
  if (fs.existsSync(fullPath)) {
    filename = `${today}_${safeTitle}_${Date.now().toString().slice(-4)}.md`;
    fullPath = path.join(targetDir, filename);
  }

  const tags = Array.isArray(note.tags) && note.tags.length ? note.tags : ['知界雷达收藏'];
  const md = [
    '---',
    `date: ${today}`,
    'tags:',
    ...tags.map((t) => `  - ${String(t).replace(/\r?\n/g, ' ')}`),
    note.url ? `source_url: ${String(note.url).replace(/\r?\n/g, '')}` : '',
    '---',
    '',
    `# ${note.title}`,
    '',
    note.content || '',
    '',
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');

  fs.writeFileSync(fullPath, md, 'utf8');
  return { savedPath: path.relative(vaultPath, fullPath).replace(/\\/g, '/') };
}
