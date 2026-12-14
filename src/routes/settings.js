import { readJson, sendJson } from '../http.js';
import { requireAdmin, requireUser } from '../auth.js';
import { setSetting } from '../db.js';
import { optionalText } from '../validate.js';

export function registerSettingsRoutes(router) {
  router.get('/api/settings', async (req, res, ctx) => {
    requireUser(req, ctx);
    const settings = ctx.settings();
    sendJson(res, 200, {
      deviceName: settings.device_name,
      volumeLabel: settings.volume_label,
      volumeNote: settings.volume_note,
      version: ctx.config.version,
      appName: ctx.config.appName,
    });
  });

  router.patch('/api/settings', async (req, res, ctx) => {
    requireAdmin(req, ctx);
    const body = await readJson(req);
    const deviceName = optionalText(body.deviceName, 'deviceName', { max: 40 });
    const volumeLabel = optionalText(body.volumeLabel, 'volumeLabel', { max: 30 });
    const volumeNote = optionalText(body.volumeNote, 'volumeNote', { max: 80 });
    if (deviceName) setSetting(ctx.db, 'device_name', deviceName);
    if (volumeLabel) setSetting(ctx.db, 'volume_label', volumeLabel);
    if (volumeNote !== null) setSetting(ctx.db, 'volume_note', volumeNote);
    const settings = ctx.settings();
    sendJson(res, 200, {
      deviceName: settings.device_name,
      volumeLabel: settings.volume_label,
      volumeNote: settings.volume_note,
    });
  });
}
