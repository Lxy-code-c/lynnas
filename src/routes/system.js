import { sendJson } from '../http.js';
import { requireUser } from '../auth.js';
import { systemOverview } from '../system.js';
import { dirUsage, recentFiles, scanPhotos } from '../files.js';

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
    const usage = await dirUsage(ctx.config.volumeDir);
    const photos = await scanPhotos(ctx.config.volumeDir, 240);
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

  router.get('/api/system/activity', async (req, res, ctx) => {
    requireUser(req, ctx);
    sendJson(res, 200, { recent: await recentFiles(ctx.config.volumeDir, 8) });
  });

  router.get('/api/media/photos', async (req, res, ctx) => {
    requireUser(req, ctx);
    sendJson(res, 200, { photos: await scanPhotos(ctx.config.volumeDir, 240) });
  });
}
