// BOM's warnings in Common Alerting Protocol (CAP-AU) XML, from the anonymous FTP
// feed at ftp://ftp.bom.gov.au/anon/gen/fwo/ (one <product ID>.cap.xml per warning).

export interface CapAlert {
  identifier: string;
  status: string;
  msgType: string;
  infos: CapInfo[];
}

export interface CapInfo {
  event: string;
  headline: string;
  description: string;
  /** BOM area codes ("AMOC-AreaCode" geocodes), e.g. QLD_PW015. */
  areaCodes: string[];
  /** Epoch ms, or null if missing. */
  effective: number | null;
  expires: number | null;
}

export function parseCap(xml: string): CapAlert {
  if (!/<alert[\s>]/.test(xml)) throw new Error('Not a CAP alert');
  return {
    identifier: text(xml, 'identifier'),
    status: text(xml, 'status'),
    msgType: text(xml, 'msgType'),
    infos: blocks(xml, 'info').map((info) => ({
      event: text(info, 'event'),
      headline: text(info, 'headline'),
      description: text(info, 'description'),
      areaCodes: blocks(info, 'geocode')
        .filter((g) => text(g, 'valueName') === 'AMOC-AreaCode')
        .map((g) => text(g, 'value'))
        .filter(Boolean),
      effective: time(text(info, 'effective')),
      expires: time(text(info, 'expires')),
    })),
  };
}

/** "Cancellation of …" and "Final … Warning" infos mean the warning is over for those areas. */
export function isEnded(info: CapInfo): boolean {
  return /^\s*(cancellation|final)\b/i.test(info.headline);
}

/**
 * The info block of an alert that's in force for any of `areas`, if there is one.
 * A file can hold several infos, e.g. a heatwave warning that's severe in some
 * districts and cancelled in others.
 */
export function matchAlert(alert: CapAlert, areas: ReadonlySet<string>, now: number): CapInfo | null {
  if (alert.status !== 'Actual' || alert.msgType === 'Cancel') return null;
  return (
    alert.infos.find(
      (info) =>
        info.areaCodes.some((code) => areas.has(code)) &&
        !isEnded(info) &&
        (info.expires === null || info.expires > now),
    ) ?? null
  );
}

function blocks(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]!);
}

function text(xml: string, tag: string): string {
  const raw = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1] ?? '';
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  return (cdata ? cdata[1]! : decodeEntities(raw)).trim();
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    const lower = e.toLowerCase();
    if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16));
    if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[lower]!;
  });
}

function time(value: string): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}
