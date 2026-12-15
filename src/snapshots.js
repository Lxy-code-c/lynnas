import { spawn } from 'node:child_process';
import { access, cp, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { HttpError } from './http.js';
import { relOf, safePath } from './files.js';

/** 运行 cp，带超时；失败抛错由调用方兜底。 */
function runCp(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('cp', args, { stdio: 'ignore' });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`cp 退出码 ${code}`));
    });
  });
}

/**
 * 硬链接快照：同盘秒级完成、几乎不占额外空间。
 * 本系统的写入都是「临时文件 + rename」，不会原地改已有 inode，所以快照内容不会被后续修改污染。
 * 跨盘或不支持硬链接时退化为完整复制。
 */
async function cloneTree(from, to) {
  try {
    await runCp(['-al', from, to]);
  } catch {
    await cp(from, to, { recursive: true, errorOnExist: true, force: false });
  }
}

async function uniqueName(dirAbs, name) {
  let candidate = name;
  let i = 1;
  while (true) {
    try {
      await access(join(dirAbs, candidate));
      candidate = `${name} (${i})`;
      i += 1;
    } catch {
      return candidate;
    }
  }
}

export async function createSnapshot(root, snapDir, relPath, label = '') {
  const abs = safePath(root, relPath);
  let info;
  try {
    info = await lstat(abs);
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '要快照的文件不存在');
  }
  if (abs === safePath(root, '/')) throw new HttpError(400, 'BAD_TARGET', '不能对存储根目录做快照');
  if (info.isSymbolicLink()) throw new HttpError(403, 'FORBIDDEN', '不支持和符号链接做快照');

  await mkdir(snapDir, { recursive: true });
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const slot = join(snapDir, id);
  await mkdir(slot, { recursive: true });
  const payload = join(slot, 'payload');
  try {
    await cloneTree(abs, payload);
  } catch (error) {
    await rm(slot, { recursive: true, force: true });
    throw error;
  }
  const meta = {
    id,
    name: basename(abs),
    original: relOf(root, abs),
    kind: info.isDirectory() ? 'folder' : 'file',
    label: String(label || '').trim().slice(0, 40),
    createdAt: new Date().toISOString(),
  };
  await writeFile(join(slot, 'meta.json'), JSON.stringify(meta), 'utf8');
  return meta;
}

export async function listSnapshots(snapDir) {
  let entries = [];
  try {
    entries = await readdir(snapDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      out.push(JSON.parse(await readFile(join(snapDir, entry.name, 'meta.json'), 'utf8')));
    } catch {
      /* 残缺条目忽略 */
    }
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return out;
}

export async function restoreSnapshot(root, snapDir, id) {
  if (!/^[a-z0-9-]+$/.test(String(id || ''))) throw new HttpError(422, 'BAD_ID', '快照编号无效');
  const slot = join(snapDir, id);
  let meta;
  try {
    meta = JSON.parse(await readFile(join(slot, 'meta.json'), 'utf8'));
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '快照不存在');
  }
  const originalAbs = safePath(root, meta.original);
  const parent = join(originalAbs, '..');
  await mkdir(parent, { recursive: true });
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}`;
  const targetName = await uniqueName(parent, `${basename(originalAbs)}（快照还原 ${stamp}）`);
  const target = join(parent, targetName);
  await cloneTree(join(slot, 'payload'), target);
  return relOf(root, target);
}

export async function deleteSnapshot(snapDir, id) {
  if (!/^[a-z0-9-]+$/.test(String(id || ''))) throw new HttpError(422, 'BAD_ID', '快照编号无效');
  await rm(join(snapDir, id), { recursive: true, force: true });
}
