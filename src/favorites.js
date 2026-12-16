import { lstat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { HttpError, readJson, sendJson } from './http.js';
import { requireUser } from './auth.js';
import { mimeOf, safePath } from './files.js';

async function describe(volumeDir, relPath) {
  try {
    const abs = safePath(volumeDir, relPath);
    const info = await lstat(abs);
    if (info.isSymbolicLink()) return null;
    return {
      name: basename(relPath) || '存储空间',
      path: relPath,
      kind: info.isDirectory() ? 'folder' : 'file',
      size: info.isDirectory() ? 0 : info.size,
      mtime: info.mtime.toISOString(),
      ext: info.isDirectory() ? '' : extname(relPath).toLowerCase(),
      mime: info.isDirectory() ? 'inode/directory' : mimeOf(relPath),
      missing: false,
    };
  } catch {
    return {
      name: basename(relPath) || '存储空间',
      path: relPath,
      kind: 'file',
      size: 0,
      mtime: null,
      ext: '',
      mime: 'application/octet-stream',
      missing: true,
    };
  }
}

export function registerFavoriteRoutes(router) {
  router.get('/api/favorites', async (req, res, ctx) => {
    const user = requireUser(req, ctx);
    const rows = ctx.db.prepare('SELECT path, created_at FROM favorites WHERE user_id = ? ORDER BY created_at DESC').all(user.id);
    const items = await Promise.all(
      rows.map(async (row) => ({ ...(await describe(ctx.config.volumeDir, row.path)), favoriteAt: row.created_at }))
    );
    sendJson(res, 200, { items, count: items.length });
  });

  router.post('/api/favorites', async (req, res, ctx) => {
    const user = requireUser(req, ctx);
    const body = await readJson(req);
    const path = String(body.path || '').trim();
    if (!path || path === '/') throw new HttpError(400, 'BAD_TARGET', '不能收藏存储根目录');
    const abs = safePath(ctx.config.volumeDir, path);
    const info = await lstat(abs).catch(() => null);
    if (!info) throw new HttpError(404, 'NOT_FOUND', '文件不存在');
    if (info.isSymbolicLink()) throw new HttpError(403, 'FORBIDDEN', '不能收藏符号链接');
    const exists = ctx.db.prepare('SELECT 1 AS n FROM favorites WHERE user_id = ? AND path = ?').get(user.id, path);
    if (!exists) {
      const count = ctx.db.prepare('SELECT COUNT(*) AS n FROM favorites WHERE user_id = ?').get(user.id).n;
      if (count >= 500) throw new HttpError(413, 'TOO_MANY_FAVORITES', '收藏最多 500 项，请先清理不用的');
    }
    ctx.db
      .prepare('INSERT INTO favorites (user_id, path, created_at) VALUES (?, ?, ?) ON CONFLICT(user_id, path) DO NOTHING')
      .run(user.id, path, new Date().toISOString());
    sendJson(res, 200, { ok: true, path, favorite: true });
  });

  router.delete('/api/favorites', async (req, res, ctx) => {
    const user = requireUser(req, ctx);
    const path = String(req.query.get('path') || '').trim();
    if (!path) throw new HttpError(422, 'BAD_PATH', '缺少路径');
    const result = ctx.db.prepare('DELETE FROM favorites WHERE user_id = ? AND path = ?').run(user.id, path);
    sendJson(res, 200, { ok: true, path, removed: Number(result.changes), favorite: false });
  });
}
