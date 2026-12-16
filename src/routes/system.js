import { statfsSync } from 'node:fs';
import { sendJson } from '../http.js';
import { requireUser } from '../auth.js';
import { hardwareOverview } from '../hardware.js';
import { systemOverview } from '../system.js';
import { dirUsage, recentFiles, scanPhotos } from '../files.js';
import { cached } from '../cache.js';

export function registerSystemRoutes(router) {
  // 给反向代理/监控用的轻量健康检查，不需要登录，也不暴露文件信息
  router.get('/api/health', async (req, res, ctx) => {
    let dbOk = false;
    try {
      ctx.db.prepare('SELECT 1 AS ok').get();
      dbOk = true;
    } catch {
      dbOk = false;
    }
    let fsInfo = null;
    try {
      const info = statfsSync(ctx.config.volumeDir);
      const total = info.blocks * info.bsize;
      const free = info.bavail * info.bsize;
      fsInfo = { total, free, usage: total ? Math.round(((total - free) / total) * 100) : 0 };
    } catch {
      fsInfo = null;
    }
    const ok = dbOk && Boolean(fsInfo);
    sendJson(res, ok ? 200 : 503, {
      status: ok ? 'ok' : 'degraded',
      version: ctx.config.version,
      app: ctx.config.appName,
      uptime: Math.round(process.uptime()),
      node: process.version,
      db: dbOk,
      volume: fsInfo,
      time: new Date().toISOString(),
    });
  });

  router.get('/api/system/overview', async (req, res, ctx) => {
    requireUser(req, ctx);
    const settings = ctx.settings();
    sendJson(res, 200, systemOverview({ volumeDir: ctx.config.volumeDir, deviceName: settings.device_name }));
  });

  router.get('/api/system/storage', async (req, res, ctx) => {
    requireUser(req, ctx);
    const settings = ctx.settings();
    const overview = systemOverview({ volumeDir: ctx.config.volumeDir, deviceName: settings.device_name });
    const volume = ctx.config.volumeDir;
    // 整卷扫描较重，缓存 20 秒；文件变更时由 files 路由主动失效
    const usage = await cached(`fs:usage:${volume}`, 20_000, () => dirUsage(volume));
    const photos = await cached(`fs:photos:${volume}`, 20_000, () => scanPhotos(volume, 240));
    sendJson(res, 200, {
      volume: {
        ...overview.volume,
        label: settings.volume_label,
        note: settings.volume_note,
        path: ctx.config.volumeDir,
        counts: { files: usage.files, folders: usage.folders },
        photos: photos.length,
      },
      bytes: usage.bytes,
      types: usage.byType,
      disks: overview.disks,
      // 数据卷所在文件系统才是能用的空间；独立磁盘单独列在下面
      totalCapacity: overview.volume.total,
      physicalTotal: overview.disks.reduce((sum, d) => sum + d.total, 0),
    });
  });

  router.get('/api/system/hardware', async (req, res, ctx) => {
    requireUser(req, ctx);
    const hardware = await hardwareOverview();
    const port = ctx.config.webdavPort;
    sendJson(res, 200, {
      ...hardware,
      webdav: {
        enabled: Boolean(port),
        port,
        host: ctx.config.webdavHost,
        url: port ? `http://${ctx.config.webdavHost}:${port}` : null,
      },
    });
  });

  router.get('/api/system/activity', async (req, res, ctx) => {
    requireUser(req, ctx);
    const volume = ctx.config.volumeDir;
    const limit = Math.min(100, Math.max(1, Number(req.query.get('limit') || 8)));
    sendJson(res, 200, {
      recent: await cached(`fs:recent:${volume}:${limit}`, 8_000, () => recentFiles(volume, limit)),
    });
  });

  router.get('/api/media/photos', async (req, res, ctx) => {
    requireUser(req, ctx);
    const volume = ctx.config.volumeDir;
    sendJson(res, 200, { photos: await cached(`fs:photos:${volume}`, 20_000, () => scanPhotos(volume, 240)) });
  });
}
