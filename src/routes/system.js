import { sendJson } from '../http.js';
import { requireUser } from '../auth.js';
import { hardwareOverview } from '../hardware.js';
import { systemOverview } from '../system.js';
import { dirUsage, recentFiles, scanPhotos } from '../files.js';
import { cached } from '../cache.js';

export function registerSystemRoutes(router) {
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
        counts: usage,
        photos: photos.length,
      },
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
    sendJson(res, 200, { recent: await cached(`fs:recent:${volume}`, 8_000, () => recentFiles(volume, 8)) });
  });

  router.get('/api/media/photos', async (req, res, ctx) => {
    requireUser(req, ctx);
    const volume = ctx.config.volumeDir;
    sendJson(res, 200, { photos: await cached(`fs:photos:${volume}`, 20_000, () => scanPhotos(volume, 240)) });
  });
}
