import { createReadStream } from 'node:fs';
import { lstat, open, rename as fsRename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { HttpError, readForm, readJson, sendJson } from '../http.js';
import { requireUser } from '../auth.js';
import {
  ensureDir,
  listDir,
  listTrash,
  mimeOf,
  moveToTrash,
  purgeExpiredTrash,
  purgeTrash,
  receiveUpload,
  renameNode,
  restoreFromTrash,
  safePath,
} from '../files.js';
import { text } from '../validate.js';
import { cached, invalidate } from '../cache.js';
import { createSnapshot, deleteSnapshot, listSnapshots, restoreSnapshot } from '../snapshots.js';
import { collectZipEntries, streamZip } from '../zip.js';
import { logAudit } from '../audit.js';
import { searchFiles } from '../search.js';

function encodeFilename(name) {
  return encodeURIComponent(name).replace(/['()]/g, escape);
}

export function registerFileRoutes(router) {
  router.get('/api/files', async (req, res, ctx) => {
    requireUser(req, ctx);
    const path = req.query.get('path') || '/';
    sendJson(res, 200, await listDir(ctx.config.volumeDir, path));
  });

  router.post('/api/files/folder', async (req, res, ctx) => {
    requireUser(req, ctx);
    const body = await readJson(req);
    const path = String(body.path || '/');
    const name = text(body.name, 'name', { min: 1, max: 120 });
    const created = await ensureDir(ctx.config.volumeDir, path, name);
    invalidate('fs:');
    logAudit(ctx.db, req, requireUser(req, ctx), 'folder.create', created, '');
    sendJson(res, 201, { path: created });
  });

  router.patch('/api/files/rename', async (req, res, ctx) => {
    requireUser(req, ctx);
    const body = await readJson(req);
    const path = text(body.path, 'path', { min: 1, max: 500 });
    const name = text(body.name, 'name', { min: 1, max: 120 });
    const renamed = await renameNode(ctx.config.volumeDir, path, name);
    invalidate('fs:');
    logAudit(ctx.db, req, requireUser(req, ctx), 'file.rename', path, `→ ${renamed}`);
    sendJson(res, 200, { path: renamed });
  });

  router.delete('/api/files', async (req, res, ctx) => {
    requireUser(req, ctx);
    const path = req.query.get('path') || '';
    if (!path) throw new HttpError(422, 'BAD_PATH', '缺少路径');
    if (req.query.get('permanent') === '1') {
      const abs = safePath(ctx.config.volumeDir, path);
      if (abs === ctx.config.volumeDir) throw new HttpError(400, 'BAD_TARGET', '不能删除存储根目录');
      await rm(abs, { recursive: true, force: false });
      invalidate('fs:');
      logAudit(ctx.db, req, requireUser(req, ctx), 'file.delete', path, '彻底删除');
      return sendJson(res, 200, { ok: true, permanent: true });
    }
    const moved = await moveToTrash(ctx.config.volumeDir, ctx.config.trashDir, path);
    invalidate('fs:');
    logAudit(ctx.db, req, requireUser(req, ctx), 'file.trash', path, '');
    sendJson(res, 200, moved);
  });

  router.get('/api/trash', async (req, res, ctx) => {
    requireUser(req, ctx);
    if (ctx.config.trashRetentionDays > 0) {
      await purgeExpiredTrash(ctx.config.trashDir, ctx.config.trashRetentionDays);
    }
    const items = await listTrash(ctx.config.trashDir);
    sendJson(res, 200, { items, count: items.length, retentionDays: ctx.config.trashRetentionDays });
  });

  router.post('/api/trash/restore', async (req, res, ctx) => {
    requireUser(req, ctx);
    const body = await readJson(req);
    const id = text(body.id, 'id', { min: 1, max: 60 });
    const restored = await restoreFromTrash(ctx.config.volumeDir, ctx.config.trashDir, id);
    invalidate('fs:');
    sendJson(res, 200, { path: restored });
  });

  router.delete('/api/trash', async (req, res, ctx) => {
    requireUser(req, ctx);
    const id = req.query.get('id') || '';
    await purgeTrash(ctx.config.trashDir, id || null);
    invalidate('fs:');
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/snapshots', async (req, res, ctx) => {
    requireUser(req, ctx);
    const items = await listSnapshots(ctx.config.snapshotsDir);
    sendJson(res, 200, { items, count: items.length });
  });

  router.post('/api/snapshots', async (req, res, ctx) => {
    requireUser(req, ctx);
    const body = await readJson(req);
    const path = text(body.path, 'path', { min: 1, max: 500 });
    const label = String(body.label || '').slice(0, 40);
    sendJson(res, 201, await createSnapshot(ctx.config.volumeDir, ctx.config.snapshotsDir, path, label));
  });

  router.post('/api/snapshots/restore', async (req, res, ctx) => {
    requireUser(req, ctx);
    const body = await readJson(req);
    const id = text(body.id, 'id', { min: 1, max: 60 });
    const restored = await restoreSnapshot(ctx.config.volumeDir, ctx.config.snapshotsDir, id);
    invalidate('fs:');
    sendJson(res, 200, { path: restored });
  });

  router.delete('/api/snapshots', async (req, res, ctx) => {
    requireUser(req, ctx);
    const id = req.query.get('id') || '';
    if (!id) throw new HttpError(422, 'BAD_ID', '缺少快照编号');
    await deleteSnapshot(ctx.config.snapshotsDir, id);
    sendJson(res, 200, { ok: true });
  });

  router.post('/api/files/upload', async (req, res, ctx) => {
    requireUser(req, ctx);
    const dir = req.query.get('path') || '/';
    const name = req.query.get('name') || '';
    const length = Number(req.headers['content-length'] || 0);
    if (length && length > ctx.config.maxUploadBytes) {
      throw new HttpError(413, 'FILE_TOO_LARGE', `单文件上限 ${Math.round(ctx.config.maxUploadBytes / 1024 / 1024)} MB`);
    }
    const saved = await receiveUpload(ctx.config.volumeDir, dir, name, req, ctx.config.maxUploadBytes);
    invalidate('fs:');
    logAudit(ctx.db, req, requireUser(req, ctx), 'file.upload', saved.path || name, `${saved.size || 0} B`);
    sendJson(res, 201, saved);
  });

  router.get('/api/files/raw', async (req, res, ctx) => {
    requireUser(req, ctx);
    const relPath = req.query.get('path') || '';
    const abs = safePath(ctx.config.volumeDir, relPath);
    let info;
    try {
      info = await lstat(abs);
    } catch {
      throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    }
    // 不跟随符号链接，避免卷内链接把卷外文件读出去
    if (info.isSymbolicLink()) throw new HttpError(403, 'FORBIDDEN', '不允许读取符号链接');
    if (!info.isFile()) throw new HttpError(400, 'NOT_A_FILE', '这不是文件');

    const download = req.query.get('download') === '1';
    const mime = mimeOf(abs);
    const name = basename(abs);
    const baseHeaders = {
      'Content-Type': mime,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=60',
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeFilename(name)}`,
      'Accept-Ranges': 'bytes',
    };

    const range = req.headers.range;
    if (range && /^bytes=\d*-\d*$/.test(range)) {
      const [startText, endText] = range.replace('bytes=', '').split('-');
      let start = startText ? Number(startText) : 0;
      let end = endText ? Number(endText) : info.size - 1;
      if (!startText && endText) {
        start = Math.max(0, info.size - Number(endText));
        end = info.size - 1;
      }
      if (start > end || start >= info.size) {
        res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${info.size}` });
        return res.end();
      }
      end = Math.min(end, info.size - 1);
      res.writeHead(206, {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${info.size}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') return res.end();
      return createReadStream(abs, { start, end }).pipe(res);
    }

    res.writeHead(200, { ...baseHeaders, 'Content-Length': info.size });
    if (req.method === 'HEAD') return res.end();
    createReadStream(abs).pipe(res);
  });

  // —— 全盘搜索 ——
  const SEARCH_TYPES = new Set(['', 'folder', 'image', 'video', 'audio', 'doc', 'archive', 'other']);
  router.get('/api/files/search', async (req, res, ctx) => {
    requireUser(req, ctx);
    const keyword = String(req.query.get('q') || '').trim();
    if (!keyword) throw new HttpError(422, 'BAD_QUERY', '请输入搜索关键词');
    if (keyword.length > 80) throw new HttpError(422, 'BAD_QUERY', '关键词太长');
    const type = String(req.query.get('type') || '');
    if (!SEARCH_TYPES.has(type)) throw new HttpError(422, 'BAD_TYPE', '不支持的文件类型');
    const limit = Math.min(200, Math.max(1, Number(req.query.get('limit') || 100)));
    const data = await cached(`fs:search:${keyword.toLowerCase()}:${type}:${limit}`, 15_000, () =>
      searchFiles(ctx.config.volumeDir, keyword, { limit, type })
    );
    sendJson(res, 200, { ...data, query: keyword, type });
  });

  // —— 文件校验和：备份完对一下 SHA-256，确认两边完全一致 ——
  router.get('/api/files/checksum', async (req, res, ctx) => {
    requireUser(req, ctx);
    const relPath = req.query.get('path') || '';
    if (!relPath) throw new HttpError(422, 'BAD_PATH', '缺少路径');
    const abs = safePath(ctx.config.volumeDir, relPath);
    const info = await lstat(abs).catch(() => null);
    if (!info || !info.isFile()) throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    if (info.isSymbolicLink()) throw new HttpError(403, 'FORBIDDEN', '不允许读取符号链接');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(abs)) hash.update(chunk);
    sendJson(res, 200, { path: relPath, name: basename(abs), size: info.size, sha256: hash.digest('hex') });
  });

  // —— 文本预览 ——
  const TEXT_EXT = new Set([
    '.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss',
    '.html', '.htm', '.xml', '.yml', '.yaml', '.toml', '.ini', '.conf', '.sh', '.bash', '.py', '.go',
    '.rs', '.java', '.c', '.h', '.cpp', '.hpp', '.sql', '.log', '.csv', '.env', '.gitignore', '.srt', '.ass',
  ]);
  router.get('/api/files/text', async (req, res, ctx) => {
    requireUser(req, ctx);
    const relPath = req.query.get('path') || '';
    if (!relPath) throw new HttpError(422, 'BAD_PATH', '缺少路径');
    const abs = safePath(ctx.config.volumeDir, relPath);
    const info = await lstat(abs).catch(() => null);
    if (!info || !info.isFile()) throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    if (info.isSymbolicLink()) throw new HttpError(403, 'FORBIDDEN', '不允许读取符号链接');
    if (info.size > 2 * 1024 * 1024) throw new HttpError(413, 'FILE_TOO_LARGE', '文本超过 2 MB，请下载后查看');
    const ext = extname(abs).toLowerCase();
    if (!TEXT_EXT.has(ext) && !mimeOf(abs).startsWith('text/')) {
      throw new HttpError(415, 'NOT_TEXT', '这个文件不是文本格式');
    }
    const limit = 200 * 1024;
    const length = Math.min(info.size, limit);
    const buffer = Buffer.alloc(length);
    const handle = await open(abs, 'r');
    let bytesRead = 0;
    try {
      ({ bytesRead } = await handle.read(buffer, 0, length, 0));
    } finally {
      await handle.close();
    }
    const content = buffer.subarray(0, bytesRead);
    if (content.includes(0)) throw new HttpError(415, 'NOT_TEXT', '文件里包含二进制内容');
    sendJson(res, 200, {
      path: relPath,
      name: basename(abs),
      size: info.size,
      mtime: info.mtime.toISOString(),
      truncated: info.size > limit,
      content: content.toString('utf8'),
    });
  });

  // —— 批量操作：回收站 / 彻底删除 / 移动 ——
  router.post('/api/files/batch', async (req, res, ctx) => {
    const user = requireUser(req, ctx);
    const body = await readJson(req);
    const action = String(body.action || '');
    if (!['trash', 'delete', 'move'].includes(action)) throw new HttpError(422, 'BAD_ACTION', '不支持的批量操作');
    const paths = Array.isArray(body.paths) ? [...new Set(body.paths.map((item) => String(item)).filter(Boolean))] : [];
    if (!paths.length) throw new HttpError(422, 'NO_PATHS', '没有选择文件');
    if (paths.length > 200) throw new HttpError(413, 'TOO_MANY_PATHS', '一次最多操作 200 项');

    let targetAbs = null;
    if (action === 'move') {
      const target = String(body.target || '/');
      targetAbs = safePath(ctx.config.volumeDir, target);
      const targetInfo = await stat(targetAbs).catch(() => null);
      if (!targetInfo || !targetInfo.isDirectory()) throw new HttpError(422, 'BAD_TARGET', '目标文件夹不存在');
    }

    const results = [];
    for (const relPath of paths) {
      try {
        if (relPath === '/' || !relPath) throw new HttpError(400, 'BAD_TARGET', '不能操作存储根目录');
        if (action === 'trash') {
          await moveToTrash(ctx.config.volumeDir, ctx.config.trashDir, relPath);
        } else if (action === 'delete') {
          const abs = safePath(ctx.config.volumeDir, relPath);
          if (abs === ctx.config.volumeDir) throw new HttpError(400, 'BAD_TARGET', '不能删除存储根目录');
          await rm(abs, { recursive: true, force: false });
        } else {
          const sourceAbs = safePath(ctx.config.volumeDir, relPath);
          if (targetAbs === sourceAbs || targetAbs.startsWith(sourceAbs + '/')) {
            throw new HttpError(400, 'BAD_TARGET', '不能把文件夹移动到它自己里面');
          }
          const sourceInfo = await lstat(sourceAbs);
          if (sourceInfo.isSymbolicLink()) throw new HttpError(403, 'FORBIDDEN', '不能移动符号链接');
          if (dirname(sourceAbs) === targetAbs) {
            results.push({ path: relPath, ok: true, skipped: true });
            continue;
          }
          let dest = join(targetAbs, basename(sourceAbs));
          const ext = sourceInfo.isDirectory() ? '' : extname(dest);
          const stem = sourceInfo.isDirectory() ? dest : dest.slice(0, dest.length - ext.length);
          for (let i = 1; i < 1000; i += 1) {
            if (!(await lstat(dest).catch(() => null))) break;
            dest = `${stem} (${i})${ext}`;
          }
          await fsRename(sourceAbs, dest);
        }
        results.push({ path: relPath, ok: true });
      } catch (error) {
        results.push({ path: relPath, ok: false, error: error.message || '操作失败' });
      }
    }
    invalidate('fs:');
    const done = results.filter((item) => item.ok).length;
    logAudit(ctx.db, req, user, `file.batch_${action}`, `${done}/${paths.length}`, action === 'move' ? String(body.target || '/') : '');
    sendJson(res, 200, { ok: done === paths.length, done, total: paths.length, results });
  });

  // —— 打包下载：一个或多个路径，流式 store ZIP ——
  // GET 适合单个文件和脚本；POST 表单给浏览器批量下载，避免 200 条路径把 URL 撑爆
  const serveZip = async (req, res, ctx, rawPaths) => {
    const user = requireUser(req, ctx);
    const paths = [...new Set(rawPaths.map((item) => String(item)).filter(Boolean))];
    if (!paths.length) throw new HttpError(422, 'NO_PATHS', '缺少要打包的路径');
    if (paths.length > 200) throw new HttpError(413, 'TOO_MANY_PATHS', '一次最多打包 200 项');
    const entries = await collectZipEntries(ctx.config.volumeDir, paths);
    const name = paths.length === 1 ? `${basename(paths[0]) || '存储空间'}.zip` : `LynNAS-打包-${new Date().toISOString().slice(0, 10)}.zip`;
    logAudit(ctx.db, req, user, 'file.zip', paths.slice(0, 5).join('、'), `${entries.length} 个文件`);
    try {
      await streamZip(res, entries, name);
    } catch (error) {
      console.error('[zip]', error);
      if (!res.headersSent) throw error;
      res.destroy(error);
    }
  };

  router.get('/api/files/zip', async (req, res, ctx) => {
    return serveZip(req, res, ctx, req.query.getAll('path'));
  });

  router.post('/api/files/zip', async (req, res, ctx) => {
    requireUser(req, ctx);
    const form = await readForm(req);
    return serveZip(req, res, ctx, form.getAll('path'));
  });
}
