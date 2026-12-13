import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import type { ImmichData, ImmichPhoto } from './types.js';
import './immich.css';

type OkData = Extract<ImmichData, { status: 'ok' }>;

/** Matches the .immich-slide opacity transition in immich.css. */
const FADE_MS = 1200;

interface Layer {
  el: HTMLElement;
  backdrop: HTMLImageElement;
  photo: HTMLImageElement;
}

function layer(): Layer {
  const el = h('div', 'immich-slide');
  const backdrop = h('img', 'immich-backdrop');
  const photo = h('img', 'immich-photo');
  backdrop.alt = '';
  photo.alt = '';
  backdrop.decoding = photo.decoding = 'async';
  el.append(backdrop, photo);
  return { el, backdrop, photo };
}

function yearsAgo(photo: ImmichPhoto, today: string): string {
  const years = Number(today.slice(0, 4)) - photo.year;
  return years === 1 ? '1 year ago' : `${years} years ago`;
}

function formatTaken(takenAt: string): string {
  // takenAt is the camera's local time with no offset, so parse and show it as-is.
  const date = new Date(takenAt);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export default defineClientModule<ImmichData>({
  id: 'immich',
  mount(el) {
    let data: OkData | null = null;
    let photosKey = '';
    let index = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    let layers: [Layer, Layer] | null = null;
    let front = 0;
    let caption: HTMLElement | null = null;
    /** Bumped on every slide change so a slow image load can't show a stale photo. */
    let generation = 0;

    const message = (text: string, tone = 'muted') => {
      stop();
      layers = null;
      photosKey = '';
      el.replaceChildren(moduleHeader('Memories', '📷'), h('div', `module-body module-message ${tone}`, text));
    };

    const stop = () => {
      clearInterval(timer);
      timer = undefined;
    };

    const show = (i: number) => {
      if (!data || !layers || data.photos.length === 0) return;
      const photo = data.photos[i]!;
      const gen = ++generation;
      const back = layers[1 - front]!;
      back.photo.src = photo.url;
      if (data.fit === 'contain') back.backdrop.src = photo.url;
      else back.backdrop.removeAttribute('src');
      const reveal = () => {
        if (gen !== generation || !layers || !data) return;
        const old = layers[front]!;
        back.el.classList.add('immich-slide--active');
        old.el.classList.remove('immich-slide--active');
        front = 1 - front;
        // Once the fade-out finishes, drop the old images so their decoded bitmaps and
        // GPU textures are released. If another slide has started, it already reused this layer.
        setTimeout(() => {
          if (gen !== generation) return;
          old.photo.removeAttribute('src');
          old.backdrop.removeAttribute('src');
        }, FADE_MS + 300);
        if (caption) {
          const date = formatTaken(photo.takenAt);
          caption.replaceChildren(h('span', 'immich-ago', yearsAgo(photo, data.date)));
          if (date) caption.append(h('span', 'immich-date muted', date));
        }
        // Warm the cache for the next photo so its fade starts on time.
        const next = data.photos[(i + 1) % data.photos.length];
        if (next && next !== photo) new Image().src = next.url;
      };
      back.photo.decode().then(reveal, reveal);
    };

    const build = (d: OkData) => {
      stop();
      layers = [layer(), layer()];
      front = 0;
      const stage = h('div', `immich-stage immich-stage--${d.fit}`);
      stage.append(layers[0].el, layers[1].el);
      caption = d.showCaption ? h('div', 'immich-caption') : null;
      if (caption) stage.append(caption);
      if (d.warning) {
        const warn = h('div', 'immich-warning warn', '⚠');
        warn.title = d.warning;
        stage.append(warn);
      }
      const body = h('div', 'module-body immich-body');
      body.append(stage);
      el.replaceChildren(body);
      index = 0;
      show(index);
      if (d.photos.length > 1) {
        timer = setInterval(() => {
          if (!data) return;
          index = (index + 1) % data.photos.length;
          show(index);
        }, d.slideSeconds * 1000);
      }
    };

    return {
      update(next) {
        if (next.status === 'loading') return message('Loading…');
        if (next.status === 'unconfigured') return message('Set the Immich server URL and API key in Settings.');
        if (next.status === 'error') return message(`⚠ ${next.message}`, 'warn');
        data = next;
        if (next.photos.length === 0) return message('No memories today.');
        // Rebuild only when something visible changed, so a refresh doesn't restart the slideshow.
        const key = JSON.stringify([next.photos, next.slideSeconds, next.fit, next.showCaption, next.warning, next.date]);
        if (key === photosKey && layers) return;
        photosKey = key;
        build(next);
      },
      destroy: stop,
    };
  },
});
