import { createWriteStream, lstatSync } from 'node:fs';
import { access, cp, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, extname, join, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError } from './http.js';

export const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
  '.7z': 'application/x-7z-compressed',
};

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp']);

export function mimeOf(name) {
  return MIME_BY_EXT[extname(name).toLowerCase()] || 'application/octet-stream';
}

/** 把用户传来的相对路径映射到卷内绝对路径，拒绝 .. 与符号链接逃逸。 */
export function safePath(root, relPath = '') {
  const clean = String(relPath || '').replace(/\\/g, '/').trim();
  if (clean.includes('\0')) throw new HttpError(400, 'BAD_PATH', '路径包含非法字符');
  const target = resolve(root, `.${clean.startsWith('/') ? clean : `/${clean}`}`);
  const rootAbs = resolve(root);
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) {
    throw new HttpError(403, 'FORBIDDEN', '不能访问存储卷之外的路径');
  }
  // 词法检查挡住 ../，但挡不住卷内目录符号链接。逐段 lstat，任何一段是
  // 符号链接都拒绝，避免 /link -> /etc 后再接 /hostname 把卷外文件读出来。
  let cursor = rootAbs;
  for (const part of target.slice(rootAbs.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    try {
      if (lstatSync(cursor).isSymbolicLink()) throw new HttpError(403, 'FORBIDDEN', '不允许访问符号链接路径');
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err && err.code === 'ENOENT') break;
      throw err;
    }
  }
  return target;
}

export function relOf(root, abs) {
  const rootAbs = resolve(root);
  if (abs === rootAbs) return '/';
  return abs.slice(rootAbs.length).replace(/\\/g, '/') || '/';
}

function segments(relPath = '/') {
  return relPath.split('/').filter(Boolean);
}

function breadcrumb(relPath) {
  const parts = segments(relPath).map((name) => ({ name }));
  let acc = '';
  parts.forEach((part) => {
    acc += `/${part.name}`;
    part.path = acc;
  });
  return [{ name: '存储空间', path: '/' }, ...parts];
}

function parentOf(relPath) {
  const parts = segments(relPath);
  parts.pop();
  return parts.length ? `/${parts.join('/')}` : '/';
}

export async function listDir(root, relPath = '/') {
  const abs = safePath(root, relPath);
  let info;
  try {
    info = await stat(abs);
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '目录不存在');
  }
  if (!info.isDirectory()) throw new HttpError(400, 'NOT_A_DIR', '这不是文件夹');
  const entries = (await readdir(abs, { withFileTypes: true })).filter((entry) => !entry.name.startsWith('.'));
  const items = [];
  // 大目录里逐个 await 会串行几百次系统调用，这里按 16 路并发补齐
  let cursor = 0;
  const collect = async () => {
    while (cursor < entries.length) {
      const entry = entries[cursor];
      cursor += 1;
      let st;
      try {
        st = await lstat(join(abs, entry.name));
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const kind = st.isDirectory() ? 'folder' : 'file';
      const path = `${relPath.replace(/\/$/, '')}/${entry.name}`;
      items.push({
        name: entry.name,
        path,
        kind,
        size: kind === 'file' ? st.size : 0,
        mtime: st.mtime.toISOString(),
        ext: kind === 'file' ? extname(entry.name).toLowerCase() : '',
        mime: kind === 'file' ? mimeOf(entry.name) : 'inode/directory',
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, entries.length) }, collect));
  items.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
  return {
    path: relPath.startsWith('/') ? relPath : `/${relPath}`,
    parent: parentOf(relPath),
    breadcrumb: breadcrumb(relPath),
    items,
    writable: true,
  };
}

export async function ensureDir(root, relPath, name) {
  const base = safePath(root, relPath);
  const targetName = String(name || '').trim();
  if (!targetName || targetName.includes('/') || targetName === '.' || targetName === '..') {
    throw new HttpError(422, 'BAD_NAME', '文件夹名不合法');
  }
  const target = join(base, targetName);
  try {
    const st = await stat(target);
    if (st.isDirectory()) throw new HttpError(409, 'ALREADY_EXISTS', '同名文件夹已存在');
    throw new HttpError(409, 'ALREADY_EXISTS', '同名文件已存在');
  } catch (err) {
    if (err instanceof HttpError) throw err;
  }
  await mkdir(target, { recursive: false });
  return relOf(root, target);
}

export async function renameNode(root, relPath, name) {
  const abs = safePath(root, relPath);
  if (abs === resolve(root)) throw new HttpError(400, 'BAD_TARGET', '不能重命名存储根目录');
  const targetName = String(name || '').trim();
  if (!targetName || targetName.includes('/') || targetName === '.' || targetName === '..') {
    throw new HttpError(422, 'BAD_NAME', '名称不合法');
  }
  const target = join(abs, '..', targetName);
  if (target !== abs) {
    try {
      await lstat(target);
      throw new HttpError(409, 'ALREADY_EXISTS', '同名的文件或文件夹已存在');
    } catch (err) {
      if (err instanceof HttpError) throw err;
    }
  }
  try {
    await rename(abs, target);
  } catch (err) {
    if (err && err.code === 'ENOENT') throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    throw err;
  }
  return relOf(root, target);
}

export async function removeNode(root, relPath) {
  const abs = safePath(root, relPath);
  if (abs === resolve(root)) throw new HttpError(400, 'BAD_TARGET', '不能删除存储根目录');
  await rm(abs, { recursive: true, force: false });
}

async function uniqueName(dirAbs, name) {
  const ext = extname(name);
  const stem = basename(name, ext);
  let candidate = name;
  let i = 1;
  while (true) {
    try {
      await access(join(dirAbs, candidate), fsConstants.F_OK);
      candidate = `${stem} (${i})${ext}`;
      i += 1;
    } catch {
      return candidate;
    }
  }
}

/** 同一文件系统内 rename；跨盘（TRASH_DIR 在另一块盘）时退化为复制 + 删除。 */
async function moveAcross(from, to, st) {
  try {
    await rename(from, to);
    return;
  } catch (err) {
    if (!err || err.code !== 'EXDEV') throw err;
  }
  const info = st || (await lstat(from));
  if (info.isDirectory()) {
    await cp(from, to, { recursive: true, errorOnExist: true, force: false });
  } else {
    await cp(from, to, { errorOnExist: true, force: false });
  }
  await rm(from, { recursive: true, force: true });
}

export async function receiveUpload(root, dirRel, rawName, stream, limitBytes) {
  const base = safePath(root, dirRel);
  const st = await stat(base);
  if (!st.isDirectory()) throw new HttpError(400, 'NOT_A_DIR', '上传目标不是文件夹');
  const name = String(rawName || '').trim().replace(/[\\/]/g, '');
  if (!name || name === '.' || name === '..' || name.startsWith('.upload-')) {
    throw new HttpError(422, 'BAD_NAME', '文件名不合法');
  }
  const finalName = await uniqueName(base, name);
  const target = join(base, finalName);
  const temp = join(base, `.upload-${process.pid}-${randomBytes(8).toString('hex')}.part`);

  let size = 0;
  let overflow = false;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > limitBytes) {
        overflow = true;
        cb(new HttpError(413, 'FILE_TOO_LARGE', '文件超过单文件上限'));
        return;
      }
      cb(null, chunk);
    },
  });

  try {
    await pipeline(stream, counter, createWriteStream(temp));
  } catch (err) {
    await rm(temp, { force: true });
    if (overflow) throw new HttpError(413, 'FILE_TOO_LARGE', '文件超过单文件上限');
    throw err;
  }

  let savedName = finalName;
  try {
    savedName = await uniqueName(base, name);
    await rename(temp, join(base, savedName));
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
  return {
    name: savedName,
    path: `${dirRel.replace(/\/$/, '')}/${savedName}`.replace(/^\/?/, '/'),
    size,
  };
}

export async function scanPhotos(root, max = 240) {
  const found = [];
  const walk = async (dir, depth) => {
    if (depth > 6 || found.length >= max) return;
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= max || entry.name.startsWith('.')) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs, depth + 1);
      } else if (entry.isFile() && IMAGE_EXT.has(extname(entry.name).toLowerCase())) {
        try {
          const st = await stat(abs);
          found.push({
            name: entry.name,
            path: relOf(root, abs),
            size: st.size,
            mtime: st.mtime.toISOString(),
          });
        } catch {
          /* 忽略读不到的文件 */
        }
      }
    }
  };
  await walk(resolve(root), 0);
  found.sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
  return found;
}

export async function dirUsage(root) {
  let files = 0;
  let folders = 0;
  let bytes = 0;
  const byType = { image: 0, video: 0, audio: 0, doc: 0, archive: 0, other: 0 };
  const bucketOf = (name) => {
    const ext = extname(name).toLowerCase();
    if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp', '.avif', '.heic'].includes(ext)) return 'image';
    if (['.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.wmv', '.m4v'].includes(ext)) return 'video';
    if (['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.ape'].includes(ext)) return 'audio';
    if (['.txt', '.md', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.csv'].includes(ext)) return 'doc';
    if (['.zip', '.7z', '.rar', '.tar', '.gz', '.bz2', '.xz', '.iso'].includes(ext)) return 'archive';
    return 'other';
  };
  const walk = async (dir) => {
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.upload-')) continue;
      if (entry.isDirectory()) {
        folders += 1;
        await walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        files += 1;
        try {
          const st = await lstat(join(dir, entry.name));
          bytes += st.size;
          byType[bucketOf(entry.name)] += st.size;
        } catch {
          /* 文件可能刚被删掉 */
        }
      }
    }
  };
  await walk(resolve(root));
  return { files, folders, bytes, byType };
}

export async function recentFiles(root, max = 8) {
  const found = [];
  const walk = async (dir, depth) => {
    if (depth > 5) return;
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs, depth + 1);
      } else if (entry.isFile()) {
        try {
          const st = await stat(abs);
          found.push({ name: entry.name, path: relOf(root, abs), size: st.size, mtime: st.mtime.toISOString(), ext: extname(entry.name).toLowerCase() });
        } catch {
          /* 忽略 */
        }
      }
    }
  };
  await walk(resolve(root), 0);
  found.sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
  return found.slice(0, max);
}

/* ---------------- 回收站 ---------------- */

export async function moveToTrash(root, trashDir, relPath) {
  const abs = safePath(root, relPath);
  if (abs === resolve(root)) throw new HttpError(400, 'BAD_TARGET', '不能删除存储根目录');
  let st;
  try {
    st = await lstat(abs);
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '文件不存在');
  }
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const slot = join(trashDir, id);
  await mkdir(slot, { recursive: true });
  const payload = join(slot, 'payload');
  await moveAcross(abs, payload, st);
  const meta = {
    id,
    name: basename(abs),
    original: relOf(root, abs),
    kind: st.isDirectory() ? 'folder' : 'file',
    size: st.isFile() ? st.size : 0,
    deletedAt: new Date().toISOString(),
  };
  await writeFile(join(slot, 'meta.json'), JSON.stringify(meta), 'utf8');
  return meta;
}

export async function listTrash(trashDir) {
  let entries = [];
  try {
    entries = await readdir(trashDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = JSON.parse(await readFile(join(trashDir, entry.name, 'meta.json'), 'utf8'));
      out.push(meta);
    } catch {
      /* 残缺条目忽略 */
    }
  }
  out.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
  return out;
}

export async function restoreFromTrash(root, trashDir, id) {
  if (!/^[a-z0-9-]+$/.test(String(id || ''))) throw new HttpError(422, 'BAD_ID', '回收站条目无效');
  const slot = join(trashDir, id);
  let meta;
  try {
    meta = JSON.parse(await readFile(join(slot, 'meta.json'), 'utf8'));
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '回收站里没有这个条目');
  }
  const originalAbs = safePath(root, meta.original);
  const parent = join(originalAbs, '..');
  await mkdir(parent, { recursive: true });
  const finalName = await uniqueName(parent, basename(originalAbs));
  const target = join(parent, finalName);
  await moveAcross(join(slot, 'payload'), target);
  await rm(slot, { recursive: true, force: true });
  return relOf(root, target);
}

// 回收站到期清理：days<=0 表示不自动清理
export async function purgeExpiredTrash(trashDir, days, now = Date.now()) {
  if (!Number.isFinite(days) || days <= 0) return [];
  const items = await listTrash(trashDir);
  const limit = now - days * 24 * 60 * 60 * 1000;
  const removed = [];
  for (const item of items) {
    const at = Date.parse(item.deletedAt || '');
    if (!Number.isFinite(at) || at > limit) continue;
    await rm(join(trashDir, item.id), { recursive: true, force: true });
    removed.push(item.id);
  }
  return removed;
}

export async function purgeTrash(trashDir, id = null) {
  if (id) {
    if (!/^[a-z0-9-]+$/.test(String(id))) throw new HttpError(422, 'BAD_ID', '回收站条目无效');
    await rm(join(trashDir, id), { recursive: true, force: true });
    return;
  }
  await rm(trashDir, { recursive: true, force: true });
  await mkdir(trashDir, { recursive: true });
}
