export const BOARD_SIZE = 32;
export const PIXEL_COUNT = BOARD_SIZE * BOARD_SIZE;
export const EMPTY_PIXEL = "#f8fafc";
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

export function createEmptyPixels() {
  return Array<string>(PIXEL_COUNT).fill(EMPTY_PIXEL);
}

export function toIndex(x: number, y: number) {
  return y * BOARD_SIZE + x;
}

export function isInsideBoard(x: number, y: number) {
  return x >= 0 && y >= 0 && x < BOARD_SIZE && y < BOARD_SIZE;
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
