// Sun position maths (NOAA's simplified solar position algorithm), accurate to
// well under a degree, which is plenty for a picture of the sky.

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;

/** Elevation at which the sun's upper edge touches the horizon, allowing for refraction. */
export const HORIZON = -0.833;

/** The sun's elevation above the horizon in degrees at `time`, for a place in decimal degrees. */
export function sunElevation(time: number, latitude: number, longitude: number): number {
  const t = (time / DAY_MS + 2440587.5 - 2451545) / 36525; // Julian centuries since J2000
  const l0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const c =
    Math.sin(m * RAD) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m * RAD) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m * RAD) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const lambda = l0 + c - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD));

  const y = Math.tan((eps / 2) * RAD) ** 2;
  const eqTime =
    (4 / RAD) *
    (y * Math.sin(2 * l0 * RAD) -
      2 * e * Math.sin(m * RAD) +
      4 * e * y * Math.sin(m * RAD) * Math.cos(2 * l0 * RAD) -
      0.5 * y * y * Math.sin(4 * l0 * RAD) -
      1.25 * e * e * Math.sin(2 * m * RAD)); // minutes

  const utcMinutes = (((time % DAY_MS) + DAY_MS) % DAY_MS) / 60_000;
  const solarMinutes = utcMinutes + eqTime + 4 * longitude;
  const hourAngle = (solarMinutes / 4 - 180) * RAD;
  const lat = latitude * RAD;
  const cosZenith = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  return 90 - Math.acos(Math.max(-1, Math.min(1, cosZenith))) / RAD;
}

export interface SunSample {
  time: number;
  elevation: number;
}

/** Sun elevations across the 24 hours from `dayStart`, `samples` evenly spaced (both ends included). */
export function dayCurve(dayStart: number, latitude: number, longitude: number, samples = 145): SunSample[] {
  const step = DAY_MS / (samples - 1);
  return Array.from({ length: samples }, (_, i) => {
    const time = dayStart + i * step;
    return { time, elevation: sunElevation(time, latitude, longitude) };
  });
}

/** Sunrise and sunset found in a curve; null when the sun doesn't cross the horizon that way. */
export function crossings(curve: SunSample[]): { rise: number | null; set: number | null } {
  let rise: number | null = null;
  let set: number | null = null;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1]!;
    const b = curve[i]!;
    const above = a.elevation >= HORIZON;
    if (above === b.elevation >= HORIZON) continue;
    const time = a.time + ((HORIZON - a.elevation) / (b.elevation - a.elevation)) * (b.time - a.time);
    if (!above) rise ??= time;
    else set ??= time;
  }
  return { rise, set };
}

/** Local midnight (as a timestamp) of the day containing `now`, in an IANA timezone. */
export function localDayStart(now: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const elapsed = ((get('hour') * 60 + get('minute')) * 60 + get('second')) * 1000 + (now % 1000);
  return now - elapsed;
}
