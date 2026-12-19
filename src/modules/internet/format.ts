// Shared by both halves, so it imports nothing.

/** "67.6 GB", "3.52 TB", "512 MB", "1,000 GB". Three significant figures, decimal units. */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let v = Math.abs(bytes);
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  const digits = v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 2;
  const text = v.toLocaleString('en-AU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${bytes < 0 ? '-' : ''}${text} ${units[i]}`;
}
