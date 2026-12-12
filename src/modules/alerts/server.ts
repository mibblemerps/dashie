import type { Alert } from '../../shared/types.js';
import { defineModule, importanceSetting } from '../../server/module-api.js';
import type { AlertsData } from './types.js';

interface AlertsSettings {
  maxShown: number;
  showImages: boolean;
  importanceWithAlerts: number;
  importanceIdle: number;
}

export default defineModule<AlertsSettings>({
  id: 'alerts',
  name: 'Alerts',
  description: 'Shows active alerts raised by other modules. Persistent alerts stay at the top.',
  size: { w: 4, h: 5 },
  minSize: { w: 2, h: 2 },
  defaultImportance: 0,
  settings: [
    { id: 'maxShown', name: 'Maximum alerts shown', type: 'number', default: 8, min: 1, max: 50 },
    { id: 'showImages', name: 'Show images', type: 'bool', default: true },
    importanceSetting('importanceWithAlerts', 'Importance with active alerts', 0.6),
    importanceSetting(
      'importanceIdle',
      'Importance with no alerts',
      0,
      '0 hides the module when there are no alerts (pinned modules always show).',
    ),
  ],
  start(ctx) {
    const { settings } = ctx;
    const update = (alerts: Alert[]) => {
      ctx.publish({
        alerts: alerts.slice(0, settings.maxShown),
        total: alerts.length,
        showImages: settings.showImages,
      } satisfies AlertsData);
      ctx.setImportance(alerts.length > 0 ? settings.importanceWithAlerts : settings.importanceIdle);
    };
    ctx.alerts.subscribe(update);
    update(ctx.alerts.list());
  },
});
