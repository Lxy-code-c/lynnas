import { createReadStream } from 'node:fs';
import { lstat, rm } from 'node:fs/promises';
import { basename } from 'node:path';
import { HttpError, readJson, sendJson } from '../http.js';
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
import { invalidate } from '../cache.js';
import { createSnapshot, deleteSnapshot, listSnapshots, restoreSnapshot } from '../snapshots.js';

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
    sendJson(res, 201, { path: created });
  });

  router.patch('/api/files/rename', async (req, res, ctx) => {
    requireUser(req, ctx);
    const body = await readJson(req);
    const path = text(body.path, 'path', { min: 1, max: 500 });
    const name = text(body.name, 'name', { min: 1, max: 120 });
    const renamed = await renameNode(ctx.config.volumeDir, path, name);
    invalidate('fs:');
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
      return sendJson(res, 200, { ok: true, permanent: true });
    }
    const moved = await moveToTrash(ctx.config.volumeDir, ctx.config.trashDir, path);
    invalidate('fs:');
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
}
