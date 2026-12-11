// Rectangles and sides.

import { type Orientation, type Rect, type Side } from "./types.ts";

export const SIDES: Side[] = ["left", "right", "top", "bottom"];

/** The axis a side is on: left/right are along rows (x), top/bottom along columns (y). */
export const sideAxis: Record<Side, Orientation> = { left: "row", right: "row", top: "column", bottom: "column" };
export const sideIsStart: Record<Side, boolean> = { left: true, top: true, right: false, bottom: false };
export const opposite: Record<Side, Side> = { left: "right", right: "left", top: "bottom", bottom: "top" };

/** A direction, as actions and keys name it (up, not top). */
export type Compass = "left" | "right" | "up" | "down";
/** A direction's side: up is the top, down the bottom. */
export const DIRECTION_SIDE: Record<Compass, Side> = { left: "left", right: "right", up: "top", down: "bottom" };

/** The coordinate of a rect's edge on a side. */
export function edge(r: Rect, side: Side): number {
  return side === "left" ? r.x : side === "right" ? r.x + r.w : side === "top" ? r.y : r.y + r.h;
}

/** A rect's extent along a side (the coordinates the side spans). */
export function span(r: Rect, side: Side): [number, number] {
  return sideAxis[side] === "row" ? [r.y, r.y + r.h] : [r.x, r.x + r.w];
}

/** The part of a rect next to a side, `frac` of its size across that side. */
export function slice(r: Rect, side: Side, frac: number): Rect {
  switch (side) {
    case "left":
      return { ...r, w: r.w * frac };
    case "right":
      return { ...r, x: r.x + r.w * (1 - frac), w: r.w * frac };
    case "top":
      return { ...r, h: r.h * frac };
    case "bottom":
      return { ...r, y: r.y + r.h * (1 - frac), h: r.h * frac };
  }
}

/** The coordinate of a point across / along a side's axis. */
export function across(side: Side, x: number, y: number): number {
  return sideAxis[side] === "row" ? x : y;
}
export function along(side: Side, x: number, y: number): number {
  return sideAxis[side] === "row" ? y : x;
}

export function inRect(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
}

export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

export function union(rs: Rect[]): Rect | null {
  if (!rs.length) return null;
  const x0 = Math.min(...rs.map((r) => r.x));
  const y0 = Math.min(...rs.map((r) => r.y));
  const x1 = Math.max(...rs.map((r) => r.x + r.w));
  const y1 = Math.max(...rs.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
