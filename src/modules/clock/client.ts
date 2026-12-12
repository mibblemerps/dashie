import { defineClientModule, h } from '../../client/dashboard/module-api.js';
import './clock.css';
import type { ClockData } from './types.js';

export default defineClientModule<ClockData>({
  id: 'clock',
  mount(el) {
    const time = h('div', 'clock-time text-xl');
    const date = h('div', 'clock-date text-md muted');
    el.append(h('div', 'module-body clock-body'));
    el.firstElementChild!.append(time, date);

    let options: ClockData | null = null;
    let timeFormat: Intl.DateTimeFormat | null = null;
    let dateFormat: Intl.DateTimeFormat | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const render = () => {
      if (!options || !timeFormat || !dateFormat) return;
      const now = new Date();
      time.textContent = timeFormat.format(now);
      date.textContent = dateFormat.format(now);
      date.hidden = !options.showDate;
    };

    // Re-align to the next second/minute boundary each tick so it never drifts.
    const schedule = () => {
      const now = Date.now();
      const step = options?.showSeconds ? 1000 : 60_000;
      timer = setTimeout(() => {
        render();
        schedule();
      }, step - (now % step) + 5);
    };

    return {
      update(data) {
        options = data;
        const timeZone = data.timezone ?? undefined;
        timeFormat = new Intl.DateTimeFormat(undefined, {
          hour: 'numeric',
          minute: '2-digit',
          ...(data.showSeconds ? { second: '2-digit' } : {}),
          hour12: !data.use24Hour,
          timeZone,
        });
        dateFormat = new Intl.DateTimeFormat(undefined, {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          timeZone,
        });
        clearTimeout(timer);
        render();
        schedule();
      },
      destroy() {
        clearTimeout(timer);
      },
    };
  },
});
