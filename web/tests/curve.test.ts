import { describe, expect, test } from "bun:test";
import { drawSegment, insert, prune, removeBetween, removeNear, span, valueAt } from "../src/curve.ts";

describe("curve", () => {
  test("insert keeps the points in beat order and replaces the same beat", () => {
    const pts: [number, number][] = [];
    insert(pts, 2, 10);
    insert(pts, 1, 5);
    insert(pts, 3, 15);
    expect(pts).toEqual([[1, 5], [2, 10], [3, 15]]);
    insert(pts, 2, 12);
    expect(pts).toEqual([[1, 5], [2, 12], [3, 15]]);
  });

  test("removeBetween removes the swept range, including its edges", () => {
    const pts: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 4]];
    removeBetween(pts, 1, 2);
    expect(pts).toEqual([[0, 1], [3, 4]]);
  });

  test("redrawing a dense curve replaces swept points, including when doubling back", () => {
    const pts: [number, number][] = [[0, 60], [1, 67], [1.1, 60], [1.2, 61], [1.3, 60], [2, 60], [3, 62]];
    drawSegment(pts, 1, 1.3, 68);
    drawSegment(pts, 1.3, 2, 69);
    expect(pts).toEqual([[0, 60], [1, 67], [1.3, 68], [2, 69], [3, 62]]);
    drawSegment(pts, 2, 1, 65);
    expect(pts).toEqual([[0, 60], [1, 65], [2, 69], [3, 62]]);
  });

  test("removeNear removes the points under the eraser", () => {
    const pts: [number, number][] = [[0, 1], [1, 2], [2, 3]];
    removeNear(pts, 1.02, 0.05);
    expect(pts).toEqual([[0, 1], [2, 3]]);
  });

  test("valueAt interpolates inside and is null outside", () => {
    const pts: [number, number][] = [[1, 10], [3, 20]];
    expect(valueAt(pts, 1)).toBe(10);
    expect(valueAt(pts, 2)).toBe(15);
    expect(valueAt(pts, 3)).toBe(20);
    expect(valueAt(pts, 0.5)).toBeNull();
    expect(valueAt(pts, 3.5)).toBeNull();
    expect(valueAt([], 1)).toBeNull();
    expect(span(pts)).toEqual([1, 3]);
    expect(span([])).toBeNull();
  });

  test("prune sorts, drops non-finite points, and keeps the last point at a beat", () => {
    const pts: [number, number][] = [[3, 4], [1, 1], [Number.NaN, 2], [2, Number.NaN], [1, 2]];
    prune(pts);
    expect(pts).toEqual([[1, 2], [3, 4]]);
  });
});
