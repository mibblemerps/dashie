import { defineClientModule, h, moduleHeader } from '../../client/dashboard/module-api.js';
import { currentPosition } from './api.js';
import type { NowPlayingData, NowPlayingTrack } from './types.js';
import './nowplaying.css';

interface Card {
  el: HTMLElement;
  /** What the card was built from, to tell whether it can be reused. */
  key: string;
  track: NowPlayingTrack;
  status: HTMLElement;
  fill: HTMLElement | null;
  time: HTMLElement | null;
}

function formatClock(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Fields that need the card rebuilt when they change; position and play state are updated in place. */
function cardKey(t: NowPlayingTrack): string {
  return JSON.stringify([t.device, t.title, t.artist, t.album, t.artworkUrl, t.durationMs > 0]);
}

function buildCard(track: NowPlayingTrack): Card {
  const el = h('div', 'np-card');
  if (track.artworkUrl) {
    const art = h('img', 'np-art');
    art.alt = '';
    art.decoding = 'async';
    art.referrerPolicy = 'no-referrer';
    art.addEventListener('error', () => art.remove());
    art.src = track.artworkUrl;
    el.append(art);
  }

  const info = h('div', 'np-info');
  const status = h('div', 'np-status muted');
  info.append(status, h('div', 'np-title', track.title));
  if (track.artist) info.append(h('div', 'np-artist muted', track.artist));

  let fill: HTMLElement | null = null;
  let time: HTMLElement | null = null;
  if (track.durationMs > 0) {
    const progress = h('div', 'np-progress');
    const meter = h('div', 'meter np-meter');
    fill = h('div', 'meter-fill');
    meter.append(fill);
    time = h('div', 'np-time muted');
    progress.append(meter, time);
    info.append(progress);
  }
  el.append(info);
  return { el, key: cardKey(track), track, status, fill, time };
}

function refreshCard(card: Card, now: number) {
  const { track } = card;
  card.el.classList.toggle('np-card--paused', !track.playing);
  const where = track.device ? ` on ${track.device}` : '';
  card.status.textContent = track.playing ? `▶ Playing${where}` : `⏸ Paused${where}`;
  if (card.fill && card.time) {
    const position = currentPosition(track, now);
    card.fill.style.width = `${(position / track.durationMs) * 100}%`;
    card.time.textContent = `${formatClock(position)} / ${formatClock(track.durationMs)}`;
  }
}

export default defineClientModule<NowPlayingData>({
  id: 'nowplaying',
  mount(el) {
    let cards: Card[] = [];
    let body: HTMLElement | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;

    const stop = () => {
      clearInterval(timer);
      timer = undefined;
    };

    const message = (text: string, tone = 'muted') => {
      stop();
      cards = [];
      body = null;
      el.replaceChildren(moduleHeader('Now playing', '🎵'), h('div', `module-body module-message ${tone}`, text));
    };

    const tick = () => {
      const now = Date.now();
      for (const card of cards) refreshCard(card, now);
    };

    const show = (tracks: NowPlayingTrack[]) => {
      if (!body) {
        body = h('div', 'module-body np-body');
        el.replaceChildren(body);
      }
      // Reuse cards whose track hasn't changed, so the artwork doesn't flicker on every poll.
      const old = new Map(cards.map((c) => [c.key, c]));
      cards = tracks.map((track) => {
        const reused = old.get(cardKey(track));
        if (reused) {
          old.delete(reused.key);
          reused.track = track;
          return reused;
        }
        return buildCard(track);
      });
      body.replaceChildren(...cards.map((c) => c.el));
      tick();
      if (tracks.some((t) => t.playing && t.durationMs > 0)) {
        timer ??= setInterval(tick, 1000);
      } else {
        stop();
      }
    };

    return {
      update(data) {
        if (data.status === 'loading') return message('Loading…');
        if (data.status === 'unconfigured') return message('Set the Music Stats server URL and token in Settings.');
        if (data.status === 'error') return message(`⚠ ${data.message}`, 'warn');
        if (data.tracks.length === 0) return message('Nothing playing.');
        show(data.tracks);
      },
      destroy: stop,
    };
  },
});
