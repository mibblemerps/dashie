import type { GridPosition, GridSize, Layout, LayoutMode, ModuleSize, Placement } from '../shared/types.js';

export interface LayoutItem {
  moduleId: string;
  size: ModuleSize;
  pinned: GridPosition | null;
  importance: number;
}

export interface LayoutOptions {
  mode?: LayoutMode;
  /** The current layout, so the exact search can keep modules where they already are. */
  previous?: Layout | null;
  /**
   * Search steps allowed in exact mode, per attempt and in total, after which it stops searching.
   * Each step is cheap; the defaults keep the worst case around tens of milliseconds.
   */
  searchBudget?: { perSearch: number; total: number };
}

const DEFAULT_SEARCH_BUDGET = { perSearch: 20_000, total: 50_000 };

/**
 * Packs modules into the grid.
 *
 * 1. Pinned modules go exactly where they're pinned (regardless of importance).
 * 2. Dynamic modules with importance > 0 are sorted by importance (highest first,
 *    ties broken by module ID so the order is stable) and packed by the chosen mode:
 *    - `first-fit`: each is placed in the first spot it fits, scanning row by row from the top-left.
 *    - `exact`: each is kept if *some* arrangement fits it alongside every module already kept,
 *      found by backtracking. Of the arrangements that fit, the one moving the fewest modules
 *      from the previous layout wins.
 * 3. Dynamic modules that don't fit are dropped.
 */
export function computeLayout(grid: GridSize, items: LayoutItem[], options: LayoutOptions = {}): Layout {
  const board = new Board(grid);
  const placements: Placement[] = [];
  const dropped: string[] = [];

  for (const item of items) {
    if (!item.pinned) continue;
    const { x, y } = item.pinned;
    if (!board.fits(x, y, item.size)) {
      // Config validation should prevent this; never let a bad pin break the board.
      dropped.push(item.moduleId);
      continue;
    }
    board.occupy(x, y, item.size);
    placements.push({ moduleId: item.moduleId, x, y, ...item.size, pinned: true });
  }

  const dynamic = items
    .filter((item) => !item.pinned && item.importance > 0)
    .sort((a, b) => b.importance - a.importance || a.moduleId.localeCompare(b.moduleId));

  const packed =
    options.mode === 'exact'
      ? packExact(board, dynamic, options.previous ?? null, options.searchBudget ?? DEFAULT_SEARCH_BUDGET)
      : packFirstFit(board, dynamic);

  for (const item of dynamic) {
    const spot = packed.get(item.moduleId);
    if (spot) placements.push({ moduleId: item.moduleId, ...spot, ...item.size, pinned: false });
    else dropped.push(item.moduleId);
  }

  return { grid: { ...grid }, placements, dropped };
}

export function layoutsEqual(a: Layout, b: Layout): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

class Board {
  readonly cells: Uint8Array;

  constructor(readonly grid: GridSize) {
    this.cells = new Uint8Array(grid.cols * grid.rows);
  }

  clone(): Board {
    const copy = new Board(this.grid);
    copy.cells.set(this.cells);
    return copy;
  }

  fits(x: number, y: number, { w, h }: ModuleSize): boolean {
    const { cols, rows } = this.grid;
    if (x < 0 || y < 0 || x + w > cols || y + h > rows) return false;
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        if (this.cells[row * cols + col]) return false;
      }
    }
    return true;
  }

  occupy(x: number, y: number, { w, h }: ModuleSize, value = 1): void {
    const { cols } = this.grid;
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) this.cells[row * cols + col] = value;
    }
  }

  freeCount(): number {
    let free = 0;
    for (const cell of this.cells) if (!cell) free++;
    return free;
  }
}

// ---- First fit ----

function packFirstFit(board: Board, items: LayoutItem[]): Map<string, GridPosition> {
  const result = new Map<string, GridPosition>();
  for (const item of items) {
    const spot = findFirstSpot(board, item.size);
    if (!spot) continue;
    board.occupy(spot.x, spot.y, item.size);
    result.set(item.moduleId, spot);
  }
  return result;
}

function findFirstSpot(board: Board, size: ModuleSize): GridPosition | null {
  for (let y = 0; y + size.h <= board.grid.rows; y++) {
    for (let x = 0; x + size.w <= board.grid.cols; x++) {
      if (board.fits(x, y, size)) return { x, y };
    }
  }
  return null;
}

// ---- Exact search ----

/**
 * Highest importance first, each module is kept if the kept set plus it can still be packed.
 * That gives the best possible set in priority order: a module is only ever dropped if it can't
 * fit alongside every more important one. The final arrangement then minimises how many modules
 * move from the previous layout.
 *
 * If a search runs out of budget the module is treated as not fitting, so a pathological case
 * degrades to dropping a module rather than stalling the server.
 */
function packExact(
  board: Board,
  items: LayoutItem[],
  previous: Layout | null,
  budget: { perSearch: number; total: number },
): Map<string, GridPosition> {
  const prev = new Map<string, Placement>();
  for (const p of previous?.placements ?? []) {
    if (!p.pinned) prev.set(p.moduleId, p);
  }

  let kept: SearchItem[] = [];
  let witness = new Map<string, GridPosition>();
  let remaining = budget.total;
  for (const item of items) {
    const area = item.size.w * item.size.h;
    // Can't possibly fit by area, or doesn't fit the grid at all: skip the search.
    if (area > board.freeCount() - kept.reduce((sum, k) => sum + k.area, 0)) continue;
    if (item.size.w > board.grid.cols || item.size.h > board.grid.rows) continue;

    const candidate = [...kept, toSearchItem(item, board.grid, prev.get(item.moduleId))];
    // First fit usually finds a packing straight away; only search when it can't.
    let packing = firstFitAll(board.clone(), candidate);
    if (!packing && remaining > 0) {
      const search = new PackingSearch(board.clone(), candidate, Math.min(budget.perSearch, remaining), true);
      packing = search.solve();
      remaining -= search.steps;
    }
    if (!packing) continue;
    kept = candidate;
    witness = packing;
  }
  // The kept set is known to fit; now find the arrangement that moves the fewest modules.
  return new PackingSearch(board, kept, budget.perSearch, false).solve() ?? witness;
}

/** First fit of every item in order, or null if any doesn't fit. */
function firstFitAll(board: Board, items: SearchItem[]): Map<string, GridPosition> | null {
  const result = new Map<string, GridPosition>();
  for (const item of items) {
    const spot = findFirstSpot(board, item.size);
    if (!spot) return null;
    board.occupy(spot.x, spot.y, item.size);
    result.set(item.moduleId, spot);
  }
  return result;
}

interface SearchItem {
  moduleId: string;
  size: ModuleSize;
  area: number;
  /** Cell index of the top-left corner in the previous layout, or -1 if it wasn't placed (at this size). */
  prevCell: number;
}

function toSearchItem(item: LayoutItem, grid: GridSize, prev: Placement | undefined): SearchItem {
  const sameSize = prev && prev.w === item.size.w && prev.h === item.size.h;
  return {
    moduleId: item.moduleId,
    size: item.size,
    area: item.size.w * item.size.h,
    prevCell: sameSize && prev.x + prev.w <= grid.cols && prev.y + prev.h <= grid.rows ? prev.y * grid.cols + prev.x : -1,
  };
}

function sizeKey({ w, h }: ModuleSize): string {
  return `${w}x${h}`;
}

/**
 * Branch and bound over "first empty cell" decisions: the first empty cell (row-major) either
 * gets an item's top-left corner, or is left empty for good. Every packing is reachable this
 * way, so if this finds nothing (within budget), nothing fits.
 *
 * Cost is the number of items not at their previous position, minimised.
 */
class PackingSearch {
  private readonly placed: (GridPosition | null)[];
  private bestCost = Infinity;
  private best: Map<string, GridPosition> | null = null;
  steps = 0;
  private readonly cols: number;
  private readonly cellCount: number;

  constructor(
    private readonly board: Board,
    private readonly items: SearchItem[],
    private readonly budget: number,
    /** Stop at the first packing found, when only asking whether the items fit at all. */
    private readonly firstOnly: boolean,
  ) {
    this.placed = items.map(() => null);
    this.cols = board.grid.cols;
    this.cellCount = board.cells.length;
  }

  solve(): Map<string, GridPosition> | null {
    const needed = this.items.reduce((sum, item) => sum + item.area, 0);
    this.search(0, this.board.freeCount() - needed, this.items.length, 0);
    return this.best;
  }

  /** Returns true to stop searching (perfect solution found, or out of budget). */
  private search(from: number, slack: number, remaining: number, cost: number): boolean {
    if (remaining === 0) {
      if (cost < this.bestCost) {
        this.bestCost = cost;
        this.best = new Map(this.items.map((item, i) => [item.moduleId, this.placed[i]!]));
      }
      return cost === 0 || this.firstOnly;
    }
    if (++this.steps > this.budget) return true;

    let cell = from;
    while (cell < this.cellCount && this.board.cells[cell]) cell++;
    if (cell >= this.cellCount) return false;

    // Lower bound: unplaced items with no previous spot, or whose previous corner is behind us,
    // will count as moved wherever they go.
    let bound = cost;
    for (let i = 0; i < this.items.length; i++) {
      if (!this.placed[i] && this.items[i]!.prevCell < cell) bound++;
    }
    if (bound >= this.bestCost) return false;

    const x = cell % this.cols;
    const y = (cell - x) / this.cols;

    // An item returning to its previous spot first, then the rest in priority order.
    // Of same-sized items, the ones that will count as moved wherever they go (no previous spot, or
    // it's behind us) are interchangeable, and swapping one in for an item that could still reach
    // its previous spot never costs more. So per size: one of those if there is one, else each item.
    const doomed = (i: number): boolean => this.items[i]!.prevCell < cell;
    const order: number[] = [];
    const doomedSizes = new Set<string>();
    for (let i = 0; i < this.items.length; i++) {
      if (this.placed[i] || !doomed(i)) continue;
      const key = sizeKey(this.items[i]!.size);
      if (!doomedSizes.has(key)) order.push(i);
      doomedSizes.add(key);
    }
    for (let i = 0; i < this.items.length; i++) {
      if (this.placed[i] || doomed(i)) continue;
      if (this.items[i]!.prevCell === cell) order.push(i);
      else if (!doomedSizes.has(sizeKey(this.items[i]!.size))) order.push(i);
    }
    order.sort((a, b) => Number(this.items[b]!.prevCell === cell) - Number(this.items[a]!.prevCell === cell) || a - b);
    for (const i of order) {
      const item = this.items[i]!;
      const atPrev = item.prevCell === cell;
      if (!this.board.fits(x, y, item.size)) continue;
      this.board.occupy(x, y, item.size);
      this.placed[i] = { x, y };
      const stop = this.search(cell + 1, slack, remaining - 1, cost + (atPrev ? 0 : 1));
      this.placed[i] = null;
      this.board.occupy(x, y, item.size, 0);
      if (stop) return true;
    }

    // Leave this cell empty.
    if (slack > 0) {
      this.board.cells[cell] = 2;
      const stop = this.search(cell + 1, slack - 1, remaining, cost);
      this.board.cells[cell] = 0;
      if (stop) return true;
    }
    return false;
  }
}
