import { defineModule, importanceSetting } from '../../server/module-api.js';
import type { ClockData } from './types.js';

interface ClockSettings {
  use24Hour: boolean;
  showSeconds: boolean;
  showDate: boolean;
  timezone: string;
  showSunArc: boolean;
  latitude: number | null;
  longitude: number | null;
  importance: number;
}

export default defineModule<ClockSettings>({
  id: 'clock',
  name: 'Clock',
  description: 'Current time and date, and optionally where the sun is.',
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
    {
      id: 'showSunArc',
      category: 'Sun',
      name: 'Show sun arc',
      type: 'bool',
      default: true,
      hint: 'Shows where the sun is beside the time. Needs a latitude and longitude.',
    },
    {
      id: 'latitude',
      category: 'Sun',
      name: 'Latitude',
      type: 'number',
      default: null,
      min: -90,
      max: 90,
      step: 0.0001,
      hint: 'Decimal degrees, negative for south.',
    },
    {
      id: 'longitude',
      category: 'Sun',
      name: 'Longitude',
      type: 'number',
      default: null,
      min: -180,
      max: 180,
      step: 0.0001,
      hint: 'Decimal degrees, negative for west.',
    },
    importanceSetting('importance', 'Importance', 0.5),
  ],
  start(ctx) {
    const override = ctx.settings.timezone.trim() || null;
    if (override) {
      // Throws RangeError for unknown zones, which shows as a module error.
      new Intl.DateTimeFormat(undefined, { timeZone: override });
    }
    const { latitude, longitude } = ctx.settings;
    const sunOn = ctx.settings.showSunArc && latitude !== null && longitude !== null;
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
        latitude: sunOn ? latitude : null,
        longitude: sunOn ? longitude : null,
      } satisfies ClockData);
    };
    // The general timezone can change without a restart.
    if (!override) ctx.interval(publish, 60_000);
    publish();
    ctx.setImportance(ctx.settings.importance);
  },
});
