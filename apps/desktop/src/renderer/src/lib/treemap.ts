/**
 * PL-15: the squarified treemap layout (Bruls, Huizing and van Wijk, 2000). Pure: items with a value in, one rectangle
 * per item out, in the order the items came (largest first is best). Linear in the number of items, so a level with
 * thousands of folders still lays out at once.
 */

export interface TreemapItem {
  key: string;
  value: number;
}

export interface TreemapRect {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Each item gets at least this share of the total, so a near-empty folder still has a cell to click. */
export const MIN_SHARE = 0.002;

/**
 * Lays `items` out in a `width` by `height` box. Values below `MIN_SHARE` of the total are raised to it; items are
 * placed largest first. Returns nothing for an empty box or no items.
 */
export function squarify(items: readonly TreemapItem[], width: number, height: number): TreemapRect[] {
  if (!items.length || width <= 0 || height <= 0) return [];
  const raw = items.reduce((n, i) => n + Math.max(0, i.value), 0);
  const floor = raw > 0 ? raw * MIN_SHARE : 1;
  const sorted = items.map((i) => ({ key: i.key, value: Math.max(floor, i.value) })).sort((a, b) => b.value - a.value);
  const total = sorted.reduce((n, i) => n + i.value, 0);
  const scale = (width * height) / total;
  const out: TreemapRect[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let row: { key: string; area: number }[] = [];
  let sum = 0;
  let min = Infinity;
  let max = 0;

  const worst = (s: number, lo: number, hi: number, side: number) => {
    const s2 = s * s;
    const side2 = side * side;
    return Math.max((side2 * hi) / s2, s2 / (side2 * lo));
  };

  const flush = () => {
    if (!row.length) return;
    if (w >= h) {
      // A column at the left, as tall as the box.
      const colW = sum / h;
      let cy = y;
      for (const r of row) {
        const rh = r.area / colW;
        out.push({ key: r.key, x, y: cy, w: colW, h: rh });
        cy += rh;
      }
      x += colW;
      w = Math.max(0, w - colW);
    } else {
      // A row at the top, as wide as the box.
      const rowH = sum / w;
      let cx = x;
      for (const r of row) {
        const rw = r.area / rowH;
        out.push({ key: r.key, x: cx, y, w: rw, h: rowH });
        cx += rw;
      }
      y += rowH;
      h = Math.max(0, h - rowH);
    }
    row = [];
    sum = 0;
    min = Infinity;
    max = 0;
  };

  for (const item of sorted) {
    const area = item.value * scale;
    const side = Math.min(w, h);
    if (row.length && side > 0) {
      const before = worst(sum, min, max, side);
      const after = worst(sum + area, Math.min(min, area), Math.max(max, area), side);
      if (after > before) flush();
    }
    row.push({ key: item.key, area });
    sum += area;
    min = Math.min(min, area);
    max = Math.max(max, area);
  }
  flush();
  return out;
}
