/**
 * A parameter curve: points [beat, absolute value], sorted by beat. Nothing here knows about
 * defaults: a point is exactly the value the editor drew.
 */
export type CurvePoint = [number, number];

/** Insert (beat, value), replacing points at the same beat (within `eps`). */
export function insert(pts: CurvePoint[], beat: number, value: number, eps = 1e-9): void {
  let lo = 0, hi = pts.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (pts[m][0] < beat) lo = m + 1;
    else hi = m;
  }
  let a = lo, z = lo;
  if (eps > 0) {
    while (a > 0 && Math.abs(pts[a - 1][0] - beat) <= eps) a--;
    while (z < pts.length && Math.abs(pts[z][0] - beat) <= eps) z++;
  }
  if (a === z) {
    if (z < pts.length && pts[z][0] === beat) pts[z] = [beat, value];
    else pts.splice(z, 0, [beat, value]);
  } else {
    pts.splice(a, z - a, [beat, value]);
  }
}

/** Extend a freehand stroke, keeping its previous endpoint and replacing the swept points. */
export function drawSegment(pts: CurvePoint[], from: number, to: number, value: number): void {
  const first = upperBound(pts, Math.min(from, to));
  const end = lowerBound(pts, Math.max(from, to));
  if (end > first) pts.splice(first, end - first);
  insert(pts, to, value);
}

/** Remove the swept pitch range, retaining the two sides as independent strokes. */
export function cutPitchStrokes(strokes: CurvePoint[][], lo: number, hi: number, active?: CurvePoint[]): void {
  for (let i = strokes.length - 1; i >= 0; i--) {
    const pts = strokes[i];
    if (pts === active || !pts.length || pts[0][0] > hi || pts[pts.length - 1][0] < lo) continue;
    const left = pts.slice(0, lowerBound(pts, lo));
    const right = pts.slice(upperBound(pts, hi));
    // Preserve the shape up to the cut even when it falls between sparse samples.
    if (left.length) left.push([lo, valueAt(pts, lo)!]);
    if (right.length) right.unshift([hi, valueAt(pts, hi)!]);
    strokes.splice(i, 1, ...[left, right].filter(part => part.length));
  }
}

/** Remove every point with `lo <= beat <= hi`. */
export function removeBetween(pts: CurvePoint[], lo: number, hi: number): void {
  const a = lowerBound(pts, lo), z = upperBound(pts, hi);
  if (z > a) pts.splice(a, z - a);
}

/** Remove every point with `|beat - at| <= eps`. */
export function removeNear(pts: CurvePoint[], at: number, eps: number): void {
  const a = lowerBound(pts, at - eps), z = upperBound(pts, at + eps);
  if (z > a) pts.splice(a, z - a);
}

/** The curve's value at `beat`, or null outside its first..last point. */
export function valueAt(pts: CurvePoint[], beat: number): number | null {
  if (!pts.length || beat < pts[0][0] || beat > pts[pts.length - 1][0]) return null;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (pts[m][0] <= beat) lo = m;
    else hi = m;
  }
  const a = pts[lo], b = pts[hi];
  if (b[0] === a[0]) return b[1];
  return a[1] + ((b[1] - a[1]) * (beat - a[0])) / (b[0] - a[0]);
}

/** The beats the curve covers, or null if it has no points. */
export function span(pts: CurvePoint[]): [number, number] | null {
  return pts.length ? [pts[0][0], pts[pts.length - 1][0]] : null;
}

/** Sort, drop non-finite points, and keep one point per beat (the last one wins). */
export function prune(pts: CurvePoint[]): void {
  const clean = pts.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  clean.sort((a, b) => a[0] - b[0]);
  pts.length = 0;
  for (const p of clean) {
    const last = pts[pts.length - 1];
    if (last && last[0] === p[0]) pts[pts.length - 1] = p;
    else pts.push(p);
  }
}

function lowerBound(pts: CurvePoint[], beat: number): number {
  let lo = 0, hi = pts.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (pts[m][0] < beat) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function upperBound(pts: CurvePoint[], beat: number): number {
  let lo = 0, hi = pts.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (pts[m][0] <= beat) lo = m + 1;
    else hi = m;
  }
  return lo;
}
