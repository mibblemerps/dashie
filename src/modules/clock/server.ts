import { defineModule, importanceSetting } from '../../server/module-api.js';
import type { ClockData } from './types.js';

interface ClockSettings {
  use24Hour: boolean;
  showSeconds: boolean;
  showDate: boolean;
  timezone: string;
  importance: number;
}

export default defineModule<ClockSettings>({
  id: 'clock',
  name: 'Clock',
  description: 'Current time and date.',
  size: { w: 4, h: 2 },
  settings: [
    { id: 'use24Hour', name: '24-hour time', type: 'bool', default: true },
    { id: 'showSeconds', name: 'Show seconds', type: 'bool', default: false },
    { id: 'showDate', name: 'Show date', type: 'bool', default: true },
    {
      id: 'timezone',
      name: 'Timezone',
      type: 'string',
      default: '',
      placeholder: 'e.g. Europe/London',
      hint: 'IANA timezone name. Leave blank to use the timezone in Settings → General.',
    },
    importanceSetting('importance', 'Importance', 0.5),
  ],
  start(ctx) {
    const override = ctx.settings.timezone.trim() || null;
    if (override) {
      // Throws RangeError for unknown zones, which shows as a module error.
      new Intl.DateTimeFormat(undefined, { timeZone: override });
    }
    // The time ticks in the browser; the server just sends the display options.
    let published: string | null = null;
    const publish = () => {
      const timezone = override ?? ctx.timezone;
      if (timezone === published) return;
      published = timezone;
      ctx.publish({
        use24Hour: ctx.settings.use24Hour,
        showSeconds: ctx.settings.showSeconds,
        showDate: ctx.settings.showDate,
        timezone,
      } satisfies ClockData);
    };
    // The general timezone can change without a restart.
    if (!override) ctx.interval(publish, 60_000);
    publish();
    ctx.setImportance(ctx.settings.importance);
  },
});
