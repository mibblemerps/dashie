import type { GridPosition, GridSize, Layout, ModuleSize, Placement } from '../shared/types.js';

export interface LayoutItem {
  moduleId: string;
  size: ModuleSize;
  pinned: GridPosition | null;
  importance: number;
}

/**
 * Packs modules into the grid.
 *
 * 1. Pinned modules go exactly where they're pinned (regardless of importance).
 * 2. Dynamic modules with importance > 0 are sorted by importance (highest first,
 *    ties broken by module ID so the order is stable) and placed first-fit,
 *    scanning row by row from the top-left.
 * 3. Dynamic modules that don't fit are dropped.
 */
export function computeLayout(grid: GridSize, items: LayoutItem[]): Layout {
  const occupied: boolean[][] = Array.from({ length: grid.rows }, () =>
    Array<boolean>(grid.cols).fill(false),
  );
  const placements: Placement[] = [];
  const dropped: string[] = [];

  const fits = (x: number, y: number, { w, h }: ModuleSize): boolean => {
    if (x < 0 || y < 0 || x + w > grid.cols || y + h > grid.rows) return false;
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        if (occupied[row]![col]) return false;
      }
    }
    return true;
  };

  const occupy = (x: number, y: number, { w, h }: ModuleSize): void => {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) occupied[row]![col] = true;
    }
  };

  for (const item of items) {
    if (!item.pinned) continue;
    const { x, y } = item.pinned;
    if (!fits(x, y, item.size)) {
      // Config validation should prevent this; never let a bad pin break the board.
      dropped.push(item.moduleId);
      continue;
    }
    occupy(x, y, item.size);
    placements.push({ moduleId: item.moduleId, x, y, ...item.size, pinned: true });
  }

  const dynamic = items
    .filter((item) => !item.pinned && item.importance > 0)
    .sort((a, b) => b.importance - a.importance || a.moduleId.localeCompare(b.moduleId));

  for (const item of dynamic) {
    const spot = findSpot(grid, item.size, fits);
    if (!spot) {
      dropped.push(item.moduleId);
      continue;
    }
    occupy(spot.x, spot.y, item.size);
    placements.push({ moduleId: item.moduleId, ...spot, ...item.size, pinned: false });
  }

  return { grid: { ...grid }, placements, dropped };
}

function findSpot(
  grid: GridSize,
  size: ModuleSize,
  fits: (x: number, y: number, size: ModuleSize) => boolean,
): GridPosition | null {
  for (let y = 0; y + size.h <= grid.rows; y++) {
    for (let x = 0; x + size.w <= grid.cols; x++) {
      if (fits(x, y, size)) return { x, y };
    }
  }
  return null;
}

export function layoutsEqual(a: Layout, b: Layout): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
