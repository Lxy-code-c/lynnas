import { lstat, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { mimeOf, relOf } from './files.js';

const MAX_VISITED = 30000;
const MAX_DEPTH = 14;

const TYPE_EXT = {
  image: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp', '.avif', '.heic'],
  video: ['.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.wmv', '.m4v'],
  audio: ['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.ape'],
  doc: ['.txt', '.md', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.csv'],
  archive: ['.zip', '.7z', '.rar', '.tar', '.gz', '.bz2', '.xz', '.iso'],
};
const extType = (ext) => {
  for (const [type, list] of Object.entries(TYPE_EXT)) if (list.includes(ext)) return type;
  return 'other';
};

/**
 * 全盘按文件名搜索。用队列而不是递归，避免深目录把调用栈打穿；
 * 最多访问 3 万个条目，结果上限由调用方控制。
 */
export async function searchFiles(root, keyword, { limit = 100, type = '' } = {}) {
  const needle = String(keyword || '').trim().toLowerCase();
  if (!needle) return { items: [], truncated: false, visited: 0 };
  const rootAbs = join(root);
  const queue = [{ dir: rootAbs, depth: 0, rel: '/' }];
  const items = [];
  let visited = 0;
  let truncated = false;

  while (queue.length) {
    const { dir, depth, rel } = queue.shift();
    if (depth > MAX_DEPTH) continue;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      visited += 1;
      if (visited > MAX_VISITED) {
        truncated = true;
        queue.length = 0;
        break;
      }
      const abs = join(dir, entry.name);
      const childRel = rel === '/' ? `/${entry.name}` : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        queue.push({ dir: abs, depth: depth + 1, rel: childRel });
        if (entry.name.toLowerCase().includes(needle) && (!type || type === 'folder')) {
          try {
            const st = await lstat(abs);
            items.push({
              name: entry.name,
              path: childRel,
              kind: 'folder',
              size: 0,
              mtime: st.mtime.toISOString(),
              ext: '',
              mime: 'inode/directory',
              parent: rel,
            });
          } catch {
            /* 忽略 */
          }
        }
      } else if (entry.isFile()) {
        if (!entry.name.toLowerCase().includes(needle)) continue;
        const ext = extname(entry.name).toLowerCase();
        const bucket = extType(ext);
        if (type && type !== bucket) continue;
        try {
          const st = await lstat(abs);
          items.push({
            name: entry.name,
            path: childRel,
            kind: 'file',
            size: st.size,
            mtime: st.mtime.toISOString(),
            ext,
            mime: mimeOf(entry.name),
            parent: rel,
          });
        } catch {
          /* 忽略 */
        }
      }
    }
  }

  items.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
  return { items: items.slice(0, limit), truncated: truncated || items.length > limit, visited };
}

export { extType };
export const SEARCH_LIMITS = { MAX_VISITED, MAX_DEPTH };
