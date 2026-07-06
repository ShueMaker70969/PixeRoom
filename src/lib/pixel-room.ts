export const CANVAS_SIZES = [16, 32, 64, 128, 256] as const;
export type CanvasSize = (typeof CANVAS_SIZES)[number];
export type PixelColor = string | null;

export const DEFAULT_CANVAS_SIZE: CanvasSize = 32;
export const EMPTY_PIXEL: PixelColor = null;
export const LEGACY_EMPTY_PIXEL = "#f8fafc";
export const DEFAULT_ROOM_ID = "studio-demo";
export const ROOM_STORAGE_PREFIX = "pixel-room:snapshot:";

export const PALETTE = [
  "#1c1f23",
  "#f8fafc",
  "#ef4444",
  "#f97316",
  "#facc15",
  "#22c55e",
  "#0f8b8d",
  "#3b82f6",
  "#6366f1",
  "#a855f7",
  "#ec4899",
  "#8b5e3c",
] as const;

export const USER_COLORS = [
  "#0f8b8d",
  "#e84855",
  "#4f6bed",
  "#ffb000",
  "#7a3cff",
  "#1f9d55",
  "#c2410c",
  "#be185d",
] as const;

export function isCanvasSize(value: unknown): value is CanvasSize {
  return typeof value === "number" && CANVAS_SIZES.includes(value as CanvasSize);
}

export function safeCanvasSize(value: unknown): CanvasSize {
  const numericValue = typeof value === "string" ? Number(value) : value;
  return isCanvasSize(numericValue) ? numericValue : DEFAULT_CANVAS_SIZE;
}

export function getPixelCount(canvasSize: CanvasSize) {
  return canvasSize * canvasSize;
}

export function createEmptyPixels(canvasSize: CanvasSize = DEFAULT_CANVAS_SIZE): PixelColor[] {
  return Array<PixelColor>(getPixelCount(canvasSize)).fill(EMPTY_PIXEL);
}

export function toIndex(canvasSize: CanvasSize, x: number, y: number) {
  return y * canvasSize + x;
}

export function isInsideBoard(canvasSize: CanvasSize, x: number, y: number) {
  return x >= 0 && y >= 0 && x < canvasSize && y < canvasSize;
}

export function inferCanvasSizeFromPixelCount(pixelCount: number) {
  return CANVAS_SIZES.find((size) => getPixelCount(size) === pixelCount) ?? null;
}

export function safeRoomId(input: string) {
  const normalized = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);

  return normalized || DEFAULT_ROOM_ID;
}

export function makeRoomId() {
  const fallback = Math.random().toString(36).slice(2, 10);
  const value = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? fallback;
  return `room-${value}`;
}

export function getUserColor(seed: string) {
  let hash = 0;

  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }

  return USER_COLORS[hash % USER_COLORS.length];
}