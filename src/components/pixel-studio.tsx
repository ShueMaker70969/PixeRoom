"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  type ChangeEvent,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CANVAS_SIZES,
  DEFAULT_CANVAS_SIZE,
  DEFAULT_ROOM_ID,
  EMPTY_PIXEL,
  LEGACY_EMPTY_PIXEL,
  PALETTE,
  ROOM_STORAGE_PREFIX,
  type CanvasSize,
  type PixelColor,
  createEmptyPixels,
  getPixelCount,
  getUserColor,
  inferCanvasSizeFromPixelCount,
  isCanvasSize,
  isInsideBoard,
  makeRoomId,
  safeCanvasSize,
  safeRoomId,
  toIndex,
} from "@/lib/pixel-room";
import { getSupabaseBrowserClient, hasSupabaseEnv } from "@/lib/supabase";

type Point = {
  x: number;
  y: number;
};

type PaintToolMode = "pencil" | "tone" | "eraser" | "fill" | "line" | "rectangle" | "circle" | "eyedropper";
type SelectionToolMode = "select-rect" | "select-ellipse" | "select-lasso" | "select-polygon" | "magic-wand";
type ToolMode = PaintToolMode | SelectionToolMode;
type ToneMode = "shadow" | "light";
type WandMode = "all" | "contiguous";
type SelectionCombineMode = "replace" | "add" | "subtract";

type PixelChange = Point & {
  color: PixelColor;
  layerId?: string;
};

type SelectionMoveState = {
  origin: Point;
  sourceIndices: number[];
  sourcePixels: PixelChange[];
  offset: Point;
};

type HistoryChange = Point & {
  layerId: string;
  before: PixelColor;
  after: PixelColor;
};

type HistoryOperation = {
  changes: HistoryChange[];
  selectionBefore?: number[];
  selectionAfter?: number[];
};

type BatchPayload = {
  changes: PixelChange[];
  clientId: string;
  senderId: string;
  userName: string;
  operation: string;
  at: number;
};

type SnapshotPayload = {
  canvasSize: CanvasSize;
  layers?: PixelLayer[];
  activeLayerId?: string;
  pixels?: PixelColor[];
  clientId: string;
  senderId: string;
  at: number;
};

type LayersPayload = {
  canvasSize: CanvasSize;
  layers: PixelLayer[];
  clientId: string;
  senderId: string;
  operation: string;
  at: number;
};

type CursorPayload = {
  x: number;
  y: number;
  clientId: string;
  senderId: string;
  userName: string;
  color: string;
  at: number;
};

type PresenceValue = {
  name?: string;
  color?: string;
  online_at?: string;
};

type Peer = {
  id: string;
  name: string;
  color: string;
};

type ConnectionState = "offline" | "connecting" | "online" | "error";
type RoomAccessMode = "link" | "password";

type RoomSession = {
  roomId: string;
  channelSecret: string;
  accessMode: RoomAccessMode;
  roomPassword: string | null;
  sessionToken: string;
  participantId: string;
};

type RoomApiResult = {
  room: {
    id: string;
    channelSecret: string;
    accessMode: RoomAccessMode;
    password: string | null;
    maxParticipants: number;
    snapshot: unknown;
  };
  participant: {
    id: string;
    displayName: string;
    userColor: string;
    sessionToken: string;
  };
};

type PixelLayer = {
  id: string;
  name: string;
  visible: boolean;
  pixels: PixelColor[];
};

type StoredRoomState = {
  canvasSize: CanvasSize;
  layers: PixelLayer[];
  activeLayerId: string;
};

type ProjectLayerFile = {
  id: string;
  name: string;
  visible: boolean;
  pixels: Record<string, string>;
};

type ProjectFile = {
  version: 2;
  canvasSize: CanvasSize;
  activeLayerId: string;
  layers: ProjectLayerFile[];
};


const CANVAS_RENDER_SIZE = 768;
const MAX_PALETTE_COLORS = 27;
const MAX_HISTORY = 50;
const STORAGE_CLIENT_ID = "pixel-room:client-id";
const STORAGE_LAST_ROOM = "pixel-room:last-room";
const STORAGE_USER_NAME = "pixel-room:user-name";
const STORAGE_PALETTE = "pixel-room:palette";
const STORAGE_ZOOM = "pixel-room:zoom";
const STORAGE_EXPORT_SCALE = "pixel-room:export-scale";
const STORAGE_BRUSH_SIZE = "pixel-room:brush-size";
const STORAGE_ROOM_SESSION = "pixel-room:server-session";
const HEARTBEAT_INTERVAL_MS = 25_000;
const PIXEL_PERSIST_DEBOUNCE_MS = 60;
const PROJECT_FILE_VERSION = 2;
const LEGACY_PROJECT_FILE_VERSION = 1;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 12;
const WHEEL_ZOOM_INTENSITY = 0.002;
const EXPORT_SCALES = [1, 4, 8, 16] as const;
const GRID_INTERVAL = 8;
const TOOL_ICON_URL = "/tool-icons.png";
const TOOL_ICON_COUNT = 12;
const TONE_STRENGTH_MIN = 4;
const TONE_STRENGTH_MAX = 40;
const TONE_HUE_SHIFT_MIN = 0;
const TONE_HUE_SHIFT_MAX = 100;
const BRUSH_SIZE_MIN = 1;
const BRUSH_SIZE_MAX = 32;
const WAND_THRESHOLD_MIN = 0;
const WAND_THRESHOLD_MAX = 100;
const SELECTION_MARCH_INTERVAL_MS = 120;

const TOOLS: Array<{
  id: ToolMode;
  label: string;
  shortcut?: string;
  spriteIndex?: number;
  fallbackIcon?: string;
}> = [
  { id: "pencil", label: "ペン", shortcut: "B", spriteIndex: 0 },
  { id: "tone", label: "影/光", shortcut: "S", spriteIndex: 7 },
  { id: "eraser", label: "消しゴム", shortcut: "E", spriteIndex: 1 },
  { id: "fill", label: "バケツ", shortcut: "G", spriteIndex: 2 },
  { id: "line", label: "直線", shortcut: "L", spriteIndex: 3 },
  { id: "rectangle", label: "四角", shortcut: "U", spriteIndex: 4 },
  { id: "circle", label: "円", shortcut: "Shift+U", spriteIndex: 5 },
  { id: "eyedropper", label: "スポイト", shortcut: "I", spriteIndex: 6 },
  { id: "select-rect", label: "四角選択", shortcut: "M", spriteIndex: 10 },
  { id: "select-ellipse", label: "円選択", shortcut: "Shift+M", spriteIndex: 11 },
  { id: "select-lasso", label: "ラッソ", shortcut: "Q", spriteIndex: 9 },
  { id: "select-polygon", label: "ポリゴンラッソ", shortcut: "Shift+Q", spriteIndex: 9 },
  { id: "magic-wand", label: "マジックウォンド", shortcut: "W", spriteIndex: 8 },
];

const SHAPE_TOOL_GROUP: ToolMode[] = ["rectangle", "circle"];
const SELECTION_TOOL_GROUP: ToolMode[] = ["select-rect", "select-ellipse", "select-lasso", "select-polygon", "magic-wand"];

const TOOL_GROUPS: Array<{
  id: string;
  label: string;
  primaryTool: ToolMode;
  shortcut?: string;
  tools: ToolMode[];
}> = [
  { id: "pencil", label: "ペン", primaryTool: "pencil", shortcut: "B", tools: ["pencil"] },
  { id: "tone", label: "影/光", primaryTool: "tone", shortcut: "S", tools: ["tone"] },
  { id: "eraser", label: "消しゴム", primaryTool: "eraser", shortcut: "E", tools: ["eraser"] },
  { id: "fill", label: "バケツ", primaryTool: "fill", shortcut: "G", tools: ["fill"] },
  { id: "line", label: "直線", primaryTool: "line", shortcut: "L", tools: ["line"] },
  { id: "shape", label: "四角 / 円", primaryTool: "rectangle", shortcut: "U / Shift+U", tools: SHAPE_TOOL_GROUP },
  { id: "eyedropper", label: "スポイト", primaryTool: "eyedropper", shortcut: "I", tools: ["eyedropper"] },
  { id: "selection", label: "選択", primaryTool: "select-rect", shortcut: "M / Shift+M / Q / Shift+Q / W", tools: SELECTION_TOOL_GROUP },
];

function getToolConfig(toolId: ToolMode) {
  return TOOLS.find((tool) => tool.id === toolId) ?? TOOLS[0];
}

function getToolIconStyle(spriteIndex: number) {
  return {
    backgroundImage: "url(" + TOOL_ICON_URL + ")",
    backgroundPosition: TOOL_ICON_COUNT <= 1 ? "0 0" : (spriteIndex / (TOOL_ICON_COUNT - 1)) * 100 + "% 0",
    backgroundSize: TOOL_ICON_COUNT * 100 + "% 100%",
  };
}
function isTextEditingTarget(target: EventTarget | null) {
  if (target instanceof HTMLTextAreaElement) {
    return true;
  }

  if (target instanceof HTMLElement && target.isContentEditable) {
    return true;
  }

  if (!(target instanceof HTMLInputElement)) {
    return false;
  }

  return ["", "text", "search", "url", "tel", "email", "password", "number"].includes(target.type);
}

function getShortcutTool(event: KeyboardEvent): ToolMode | null {
  const key = event.key.toLowerCase();

  if (event.shiftKey && key === "u") {
    return "circle";
  }

  if (event.shiftKey && key === "m") {
    return "select-ellipse";
  }

  if (event.shiftKey && key === "q") {
    return "select-polygon";
  }

  if (event.shiftKey) {
    return null;
  }

  if (key === "b") {
    return "pencil";
  }

  if (key === "i") {
    return "eyedropper";
  }

  if (key === "s") {
    return "tone";
  }

  if (key === "e") {
    return "eraser";
  }

  if (key === "g") {
    return "fill";
  }

  if (key === "l") {
    return "line";
  }

  if (key === "u") {
    return "rectangle";
  }

  if (key === "m") {
    return "select-rect";
  }

  if (key === "q") {
    return "select-lasso";
  }

  if (key === "w") {
    return "magic-wand";
  }

  return null;
}

function isShapeTool(tool: ToolMode): tool is "rectangle" | "circle" {
  return tool === "rectangle" || tool === "circle";
}

function isSelectionTool(tool: ToolMode): tool is SelectionToolMode {
  return tool === "select-rect" || tool === "select-ellipse" || tool === "select-lasso" || tool === "select-polygon" || tool === "magic-wand";
}

function usesSelectionMask(tool: ToolMode) {
  return tool === "pencil" || tool === "tone" || tool === "eraser" || tool === "fill" || tool === "line" || tool === "rectangle" || tool === "circle";
}

function getSelectionCombineMode(button: number, shiftKey: boolean): SelectionCombineMode {
  if (button === 2) {
    return "subtract";
  }

  return shiftKey ? "add" : "replace";
}


function normalizeHexColor(value: string) {
  const trimmed = value.trim();
  const normalized = trimmed.startsWith("#") ? trimmed.toLowerCase() : "#" + trimmed.toLowerCase();

  if (/^#[0-9a-f]{6}$/i.test(normalized)) {
    return normalized;
  }

  if (/^#[0-9a-f]{8}$/i.test(normalized)) {
    return normalized.endsWith("ff") ? normalized.slice(0, 7) : normalized;
  }

  return null;
}

function getColorBase(value: PixelColor) {
  if (!value) {
    return PALETTE[0];
  }

  return normalizeHexColor(value)?.slice(0, 7) ?? PALETTE[0];
}

function getColorAlphaPercent(value: PixelColor) {
  const normalized = value ? normalizeHexColor(value) : null;

  if (!normalized || normalized.length !== 9) {
    return 100;
  }

  return Math.round((Number.parseInt(normalized.slice(7, 9), 16) / 255) * 100);
}

function colorAlphaToHex(alphaPercent: number) {
  return clampNumber(Math.round((clampNumber(alphaPercent, 0, 100) / 100) * 255), 0, 255)
    .toString(16)
    .padStart(2, "0");
}

function withColorAlpha(color: PixelColor, alphaPercent: number) {
  const base = getColorBase(color);
  const alpha = clampNumber(Math.round(alphaPercent), 0, 100);

  return alpha >= 100 ? base : base + colorAlphaToHex(alpha);
}
function getColorChannels(color: PixelColor) {
  const normalized = color ? normalizeHexColor(color) : null;

  if (!normalized) {
    return null;
  }

  return {
    red: Number.parseInt(normalized.slice(1, 3), 16),
    green: Number.parseInt(normalized.slice(3, 5), 16),
    blue: Number.parseInt(normalized.slice(5, 7), 16),
    alpha: normalized.length === 9 ? Number.parseInt(normalized.slice(7, 9), 16) : 255,
  };
}

function rgbaToPixelColor(red: number, green: number, blue: number, alpha: number): PixelColor {
  const normalizedAlpha = clampNumber(Math.round(alpha), 0, 255);

  if (normalizedAlpha <= 0) {
    return EMPTY_PIXEL;
  }

  const base = rgbToHex(red, green, blue);
  return normalizedAlpha >= 255 ? base : base + normalizedAlpha.toString(16).padStart(2, "0");
}

function blendSourceOver(destination: PixelColor, source: PixelColor): PixelColor {
  const sourceChannels = getColorChannels(source);

  if (!sourceChannels || sourceChannels.alpha <= 0) {
    return destination;
  }

  if (sourceChannels.alpha >= 255) {
    return rgbaToPixelColor(sourceChannels.red, sourceChannels.green, sourceChannels.blue, 255);
  }

  const destinationChannels = getColorChannels(destination);

  if (!destinationChannels || destinationChannels.alpha <= 0) {
    return rgbaToPixelColor(sourceChannels.red, sourceChannels.green, sourceChannels.blue, sourceChannels.alpha);
  }

  const sourceAlpha = sourceChannels.alpha / 255;
  const destinationAlpha = destinationChannels.alpha / 255;
  const outputAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);

  if (outputAlpha <= 0) {
    return EMPTY_PIXEL;
  }

  return rgbaToPixelColor(
    (sourceChannels.red * sourceAlpha + destinationChannels.red * destinationAlpha * (1 - sourceAlpha)) / outputAlpha,
    (sourceChannels.green * sourceAlpha + destinationChannels.green * destinationAlpha * (1 - sourceAlpha)) / outputAlpha,
    (sourceChannels.blue * sourceAlpha + destinationChannels.blue * destinationAlpha * (1 - sourceAlpha)) / outputAlpha,
    outputAlpha * 255,
  );
}

function getSwatchBackground(color: string) {
  return {
    backgroundColor: "#f6f8fb",
    backgroundImage:
      "linear-gradient(" + color + ", " + color + "), conic-gradient(#e7edf3 25%, #f6f8fb 0 50%, #e7edf3 0 75%, #f6f8fb 0)",
    backgroundSize: "100% 100%, 8px 8px",
  };
}

function normalizePixelValue(value: unknown, legacyWhiteAsTransparent = false): PixelColor | undefined {
  if (value === null) {
    return EMPTY_PIXEL;
  }

  if (legacyWhiteAsTransparent && value === LEGACY_EMPTY_PIXEL) {
    return EMPTY_PIXEL;
  }

  if (typeof value !== "string") {
    return undefined;
  }

  return normalizeHexColor(value) ?? undefined;
}

function sanitizePixelArray(
  value: unknown,
  canvasSize: CanvasSize,
  legacyWhiteAsTransparent = false,
) {
  if (!Array.isArray(value) || value.length !== getPixelCount(canvasSize)) {
    return null;
  }

  const pixels: PixelColor[] = [];

  for (const item of value) {
    const pixel = normalizePixelValue(item, legacyWhiteAsTransparent);

    if (pixel === undefined) {
      return null;
    }

    pixels.push(pixel);
  }

  return pixels;
}function makeLayerId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return "layer-" + crypto.randomUUID();
  }

  return "layer-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

function createPixelLayer(canvasSize: CanvasSize, name: string, pixels?: PixelColor[], id = makeLayerId(), visible = true): PixelLayer {
  return {
    id,
    name,
    visible,
    pixels: pixels ?? createEmptyPixels(canvasSize),
  };
}

function createDefaultLayers(canvasSize: CanvasSize, pixels?: PixelColor[]) {
  return [createPixelLayer(canvasSize, "Layer 1", pixels ?? createEmptyPixels(canvasSize), "layer-1", true)];
}

function sanitizeLayerId(value: unknown, fallback: string, usedIds: Set<string>) {
  const candidate = typeof value === "string" ? value.trim().slice(0, 80) : "";
  let id = candidate || fallback;
  let suffix = 2;

  while (usedIds.has(id)) {
    id = fallback + "-" + suffix;
    suffix += 1;
  }

  usedIds.add(id);
  return id;
}

function sanitizeLayerName(value: unknown, index: number) {
  const candidate = typeof value === "string" ? value.trim() : "";
  return candidate ? candidate.slice(0, 32) : "Layer " + (index + 1);
}

function sanitizeLayers(value: unknown, canvasSize: CanvasSize, legacyWhiteAsTransparent = false) {
  if (!Array.isArray(value)) {
    return null;
  }

  const usedIds = new Set<string>();
  const layers: PixelLayer[] = [];

  value.forEach((item, index) => {
    if (!item || typeof item !== "object") {
      return;
    }

    const candidate = item as { id?: unknown; name?: unknown; visible?: unknown; pixels?: unknown };
    const pixels = sanitizePixelArray(candidate.pixels, canvasSize, legacyWhiteAsTransparent);

    if (!pixels) {
      return;
    }

    layers.push({
      id: sanitizeLayerId(candidate.id, "layer-" + (index + 1), usedIds),
      name: sanitizeLayerName(candidate.name, index),
      visible: candidate.visible !== false,
      pixels,
    });
  });

  return layers.length > 0 ? layers : null;
}

function getActiveLayer(layers: PixelLayer[], activeLayerId: string) {
  return layers.find((layer) => layer.id === activeLayerId) ?? layers[0];
}

function normalizeRoomState(canvasSize: CanvasSize, layers: PixelLayer[] | null, activeLayerId?: unknown): StoredRoomState {
  const normalizedLayers = layers && layers.length > 0 ? layers : createDefaultLayers(canvasSize);
  const candidateActiveLayerId = typeof activeLayerId === "string" ? activeLayerId : "";
  const active = normalizedLayers.find((layer) => layer.id === candidateActiveLayerId) ?? normalizedLayers[0];

  return {
    canvasSize,
    layers: normalizedLayers,
    activeLayerId: active.id,
  };
}

function serializePixels(pixels: PixelColor[]) {
  const projectPixels: Record<string, string> = {};

  pixels.forEach((pixel, index) => {
    if (pixel) {
      projectPixels[String(index)] = pixel;
    }
  });

  return projectPixels;
}

function compositePixelAt(layers: PixelLayer[], index: number) {
  let color: PixelColor = EMPTY_PIXEL;

  [...layers].reverse().forEach((layer) => {
    if (!layer.visible) {
      return;
    }

    color = blendSourceOver(color, layer.pixels[index] ?? EMPTY_PIXEL);
  });

  return color;
}

function compositeLayers(layers: PixelLayer[], canvasSize: CanvasSize) {
  const pixelCount = getPixelCount(canvasSize);
  const pixels = createEmptyPixels(canvasSize);

  for (let index = 0; index < pixelCount; index += 1) {
    pixels[index] = compositePixelAt(layers, index);
  }

  return pixels;
}

function parsePixelMap(value: unknown, canvasSize: CanvasSize) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const pixels = createEmptyPixels(canvasSize);
  const pixelCount = getPixelCount(canvasSize);

  for (const [indexKey, item] of Object.entries(value)) {
    const index = Number(indexKey);
    const color = typeof item === "string" ? normalizeHexColor(item) : null;

    if (!Number.isInteger(index) || index < 0 || index >= pixelCount || !color) {
      return null;
    }

    pixels[index] = color;
  }

  return pixels;
}


function sanitizePalette(value: unknown) {
  const source = Array.isArray(value) ? value : [...PALETTE];
  const colors: string[] = [];

  source.forEach((item) => {
    if (typeof item !== "string") {
      return;
    }

    const color = normalizeHexColor(item);

    if (!color || colors.includes(color)) {
      return;
    }

    colors.push(color);
  });

  const limited = colors.slice(0, MAX_PALETTE_COLORS);
  return limited.length > 0 ? limited : [...PALETTE];
}

function readInitialRoomId() {
  if (typeof window === "undefined") {
    return DEFAULT_ROOM_ID;
  }

  const queryRoom = new URLSearchParams(window.location.search).get("room");
  const savedRoom = window.localStorage.getItem(STORAGE_LAST_ROOM);
  return safeRoomId(queryRoom ?? savedRoom ?? DEFAULT_ROOM_ID);
}

function readInitialUserName(clientId: string) {
  if (typeof window === "undefined") {
    return "Guest";
  }

  return window.localStorage.getItem(STORAGE_USER_NAME) || "Guest " + clientId.slice(0, 4);
}

function readStoredRoomState(roomId: string): StoredRoomState {
  const fallback = normalizeRoomState(DEFAULT_CANVAS_SIZE, createDefaultLayers(DEFAULT_CANVAS_SIZE));

  if (typeof window === "undefined") {
    return fallback;
  }

  try {
    const raw = window.localStorage.getItem(ROOM_STORAGE_PREFIX + roomId);
    const parsed = raw ? JSON.parse(raw) : null;

    if (Array.isArray(parsed)) {
      const inferredSize = inferCanvasSizeFromPixelCount(parsed.length);

      if (!inferredSize) {
        return fallback;
      }

      const pixels = sanitizePixelArray(parsed, inferredSize, true);
      return pixels ? normalizeRoomState(inferredSize, createDefaultLayers(inferredSize, pixels)) : fallback;
    }

    if (parsed && typeof parsed === "object") {
      const candidate = parsed as { activeLayerId?: unknown; canvasSize?: unknown; layers?: unknown; pixels?: unknown };
      const canvasSize = safeCanvasSize(candidate.canvasSize);
      const layers = sanitizeLayers(candidate.layers, canvasSize);

      if (layers) {
        return normalizeRoomState(canvasSize, layers, candidate.activeLayerId);
      }

      const pixels = sanitizePixelArray(candidate.pixels, canvasSize);
      return pixels ? normalizeRoomState(canvasSize, createDefaultLayers(canvasSize, pixels)) : fallback;
    }
  } catch {
    return fallback;
  }

  return fallback;
}

function readStoredPalette() {
  if (typeof window === "undefined") {
    return sanitizePalette(PALETTE);
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_PALETTE);
    return sanitizePalette(raw ? JSON.parse(raw) : PALETTE);
  } catch {
    return sanitizePalette(PALETTE);
  }
}

function clampZoom(value: number) {
  if (!Number.isFinite(value)) {
    return 1;
  }

  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

function zoomFromWheel(currentZoom: number, deltaY: number) {
  return clampZoom(currentZoom * Math.exp(-deltaY * WHEEL_ZOOM_INTENSITY));
}


function readStoredZoom() {
  if (typeof window === "undefined") {
    return 1;
  }

  const raw = window.localStorage.getItem(STORAGE_ZOOM);

  if (!raw) {
    return 1;
  }

  const value = Number(raw);
  return Number.isFinite(value) ? clampZoom(value) : 1;
}

function readStoredExportScale() {
  if (typeof window === "undefined") {
    return 16;
  }

  const value = Number(window.localStorage.getItem(STORAGE_EXPORT_SCALE));
  return EXPORT_SCALES.includes(value as (typeof EXPORT_SCALES)[number]) ? value : 16;
}

function clampBrushSize(value: number) {
  if (!Number.isFinite(value)) {
    return BRUSH_SIZE_MIN;
  }

  return Math.min(BRUSH_SIZE_MAX, Math.max(BRUSH_SIZE_MIN, Math.round(value)));
}

function readStoredBrushSize() {
  if (typeof window === "undefined") {
    return BRUSH_SIZE_MIN;
  }

  return clampBrushSize(Number(window.localStorage.getItem(STORAGE_BRUSH_SIZE)));
}

function getInitialClientId() {
  if (typeof window === "undefined") {
    return "server";
  }

  const existing = window.sessionStorage.getItem(STORAGE_CLIENT_ID);

  if (existing) {
    return existing;
  }

  const next = globalThis.crypto?.randomUUID?.() ?? makeRoomId();
  window.sessionStorage.setItem(STORAGE_CLIENT_ID, next);
  return next;
}

function pointKey(point: Point) {
  return point.x + ":" + point.y;
}

function uniquePoints(points: Point[], canvasSize: CanvasSize) {
  const seen = new Set<string>();
  const unique: Point[] = [];

  points.forEach((point) => {
    if (!isInsideBoard(canvasSize, point.x, point.y)) {
      return;
    }

    const key = pointKey(point);

    if (seen.has(key)) {
      return;
    }

    seen.add(key);
    unique.push(point);
  });

  return unique;
}

function getBrushPoints(point: Point, brushSize: number, canvasSize: CanvasSize) {
  const size = clampBrushSize(brushSize);
  const points: Point[] = [];
  const startOffset = -Math.floor((size - 1) / 2);
  const endOffset = startOffset + size - 1;
  const centerOffset = (startOffset + endOffset) / 2;
  const radius = Math.max(0.25, size / 2 - 0.25);

  for (let offsetY = startOffset; offsetY <= endOffset; offsetY += 1) {
    for (let offsetX = startOffset; offsetX <= endOffset; offsetX += 1) {
      if (Math.hypot(offsetX - centerOffset, offsetY - centerOffset) <= radius) {
        points.push({ x: point.x + offsetX, y: point.y + offsetY });
      }
    }
  }

  return uniquePoints(points, canvasSize);
}

function expandPointsForBrush(points: Point[], brushSize: number, canvasSize: CanvasSize) {
  const size = clampBrushSize(brushSize);

  if (size <= 1) {
    return uniquePoints(points, canvasSize);
  }

  return uniquePoints(
    points.flatMap((point) => getBrushPoints(point, size, canvasSize)),
    canvasSize,
  );
}

function getLinePoints(start: Point, end: Point, canvasSize: CanvasSize) {
  const points: Point[] = [];
  let x = start.x;
  let y = start.y;
  const dx = Math.abs(end.x - start.x);
  const dy = Math.abs(end.y - start.y);
  const sx = start.x < end.x ? 1 : -1;
  const sy = start.y < end.y ? 1 : -1;
  let error = dx - dy;

  while (true) {
    points.push({ x, y });

    if (x === end.x && y === end.y) {
      break;
    }

    const error2 = error * 2;

    if (error2 > -dy) {
      error -= dy;
      x += sx;
    }

    if (error2 < dx) {
      error += dx;
      y += sy;
    }
  }

  return uniquePoints(points, canvasSize);
}

function getRectanglePoints(start: Point, end: Point, canvasSize: CanvasSize, filled = false) {
  const xMin = Math.min(start.x, end.x);
  const xMax = Math.max(start.x, end.x);
  const yMin = Math.min(start.y, end.y);
  const yMax = Math.max(start.y, end.y);
  const points: Point[] = [];

  if (filled) {
    for (let y = yMin; y <= yMax; y += 1) {
      for (let x = xMin; x <= xMax; x += 1) {
        points.push({ x, y });
      }
    }

    return uniquePoints(points, canvasSize);
  }

  for (let x = xMin; x <= xMax; x += 1) {
    points.push({ x, y: yMin }, { x, y: yMax });
  }

  for (let y = yMin; y <= yMax; y += 1) {
    points.push({ x: xMin, y }, { x: xMax, y });
  }

  return uniquePoints(points, canvasSize);
}

function getCirclePoints(start: Point, end: Point, canvasSize: CanvasSize, filled = false) {
  const width = Math.abs(end.x - start.x);
  const height = Math.abs(end.y - start.y);
  const size = Math.max(width, height);
  const endX = start.x + Math.sign(end.x - start.x || 1) * size;
  const endY = start.y + Math.sign(end.y - start.y || 1) * size;
  const xMin = Math.min(start.x, endX);
  const xMax = Math.max(start.x, endX);
  const yMin = Math.min(start.y, endY);
  const yMax = Math.max(start.y, endY);
  const centerX = (xMin + xMax) / 2;
  const centerY = (yMin + yMax) / 2;
  const radius = Math.max(size / 2, 0.5);
  const points: Point[] = [];

  for (let y = yMin; y <= yMax; y += 1) {
    for (let x = xMin; x <= xMax; x += 1) {
      const distance = Math.hypot(x - centerX, y - centerY);

      if (filled ? distance <= radius + 0.35 : Math.abs(distance - radius) <= 0.62) {
        points.push({ x, y });
      }
    }
  }

  return uniquePoints(points, canvasSize);
}

function getShapePoints(
  tool: ToolMode,
  start: Point,
  end: Point,
  canvasSize: CanvasSize,
  brushSize = 1,
  filledShape = false,
) {
  let points: Point[] = [end];

  if (tool === "line") {
    points = getLinePoints(start, end, canvasSize);
  }

  if (tool === "rectangle") {
    points = getRectanglePoints(start, end, canvasSize, filledShape);
  }

  if (tool === "circle") {
    points = getCirclePoints(start, end, canvasSize, filledShape);
  }

  if (filledShape && isShapeTool(tool)) {
    return uniquePoints(points, canvasSize);
  }

  return expandPointsForBrush(points, brushSize, canvasSize);
}

function getFillPoints(pixels: PixelColor[], start: Point, canvasSize: CanvasSize) {
  const targetColor = pixels[toIndex(canvasSize, start.x, start.y)];
  const points: Point[] = [];
  const queue: Point[] = [start];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const point = queue.shift();

    if (!point || !isInsideBoard(canvasSize, point.x, point.y)) {
      continue;
    }

    const key = pointKey(point);

    if (visited.has(key)) {
      continue;
    }

    visited.add(key);

    if (pixels[toIndex(canvasSize, point.x, point.y)] !== targetColor) {
      continue;
    }

    points.push(point);
    queue.push(
      { x: point.x + 1, y: point.y },
      { x: point.x - 1, y: point.y },
      { x: point.x, y: point.y + 1 },
      { x: point.x, y: point.y - 1 },
    );
  }

  return points;
}

function pointFromIndex(index: number, canvasSize: CanvasSize): Point {
  return { x: index % canvasSize, y: Math.floor(index / canvasSize) };
}

function pointsToSelectionIndices(points: Point[], canvasSize: CanvasSize) {
  const indices = new Set<number>();

  points.forEach((point) => {
    if (isInsideBoard(canvasSize, point.x, point.y)) {
      indices.add(toIndex(canvasSize, point.x, point.y));
    }
  });

  return [...indices].sort((a, b) => a - b);
}

function getEllipseSelectionPoints(start: Point, end: Point, canvasSize: CanvasSize) {
  const xMin = Math.min(start.x, end.x);
  const xMax = Math.max(start.x, end.x);
  const yMin = Math.min(start.y, end.y);
  const yMax = Math.max(start.y, end.y);
  const radiusX = Math.max((xMax - xMin + 1) / 2, 0.5);
  const radiusY = Math.max((yMax - yMin + 1) / 2, 0.5);
  const centerX = xMin + radiusX - 0.5;
  const centerY = yMin + radiusY - 0.5;
  const points: Point[] = [];

  for (let y = yMin; y <= yMax; y += 1) {
    for (let x = xMin; x <= xMax; x += 1) {
      const normalizedX = (x - centerX) / radiusX;
      const normalizedY = (y - centerY) / radiusY;

      if (normalizedX * normalizedX + normalizedY * normalizedY <= 1) {
        points.push({ x, y });
      }
    }
  }

  return uniquePoints(points, canvasSize);
}

function getSelectionShapePoints(tool: SelectionToolMode, start: Point, end: Point, canvasSize: CanvasSize) {
  if (tool === "select-rect") {
    return getRectanglePoints(start, end, canvasSize, true);
  }

  if (tool === "select-ellipse") {
    return getEllipseSelectionPoints(start, end, canvasSize);
  }

  return [];
}

function isPointInsidePolygon(point: { x: number; y: number }, vertices: Array<{ x: number; y: number }>) {
  let inside = false;

  for (let index = 0, previous = vertices.length - 1; index < vertices.length; previous = index, index += 1) {
    const currentVertex = vertices[index];
    const previousVertex = vertices[previous];
    const crosses =
      currentVertex.y > point.y !== previousVertex.y > point.y &&
      point.x <
        ((previousVertex.x - currentVertex.x) * (point.y - currentVertex.y)) /
          (previousVertex.y - currentVertex.y || Number.EPSILON) +
          currentVertex.x;

    if (crosses) {
      inside = !inside;
    }
  }

  return inside;
}

function getPolygonSelectionPoints(vertices: Point[], canvasSize: CanvasSize) {
  const uniqueVertices = uniquePoints(vertices, canvasSize);

  if (uniqueVertices.length < 3) {
    return uniqueVertices;
  }

  const xValues = uniqueVertices.map((point) => point.x);
  const yValues = uniqueVertices.map((point) => point.y);
  const xMin = Math.max(0, Math.min(...xValues));
  const xMax = Math.min(canvasSize - 1, Math.max(...xValues));
  const yMin = Math.max(0, Math.min(...yValues));
  const yMax = Math.min(canvasSize - 1, Math.max(...yValues));
  const polygon = uniqueVertices.map((point) => ({ x: point.x + 0.5, y: point.y + 0.5 }));
  const points: Point[] = [];

  for (let y = yMin; y <= yMax; y += 1) {
    for (let x = xMin; x <= xMax; x += 1) {
      if (isPointInsidePolygon({ x: x + 0.5, y: y + 0.5 }, polygon)) {
        points.push({ x, y });
      }
    }
  }

  uniqueVertices.forEach((point, index) => {
    const nextPoint = uniqueVertices[(index + 1) % uniqueVertices.length];
    points.push(...getLinePoints(point, nextPoint, canvasSize));
  });

  return uniquePoints(points, canvasSize);
}

function getComparableChannels(color: PixelColor) {
  return getColorChannels(color) ?? { red: 0, green: 0, blue: 0, alpha: 0 };
}

function getRgbaDistancePercent(first: PixelColor, second: PixelColor) {
  const firstChannels = getComparableChannels(first);
  const secondChannels = getComparableChannels(second);
  const red = firstChannels.red - secondChannels.red;
  const green = firstChannels.green - secondChannels.green;
  const blue = firstChannels.blue - secondChannels.blue;
  const alpha = firstChannels.alpha - secondChannels.alpha;
  return (Math.hypot(red, green, blue, alpha) / (Math.sqrt(4) * 255)) * 100;
}

function isColorWithinThreshold(color: PixelColor, sourceColor: PixelColor, threshold: number) {
  return getRgbaDistancePercent(color, sourceColor) <= clampNumber(threshold, WAND_THRESHOLD_MIN, WAND_THRESHOLD_MAX);
}

function getMagicWandSelectionPoints(
  pixels: PixelColor[],
  start: Point,
  canvasSize: CanvasSize,
  threshold: number,
  mode: WandMode,
) {
  const sourceColor = pixels[toIndex(canvasSize, start.x, start.y)];

  if (mode === "all") {
    return pixels.flatMap((pixel, index) =>
      isColorWithinThreshold(pixel, sourceColor, threshold) ? [pointFromIndex(index, canvasSize)] : [],
    );
  }

  const points: Point[] = [];
  const queue: Point[] = [start];
  const visited = new Set<number>();

  while (queue.length > 0) {
    const point = queue.shift();

    if (!point || !isInsideBoard(canvasSize, point.x, point.y)) {
      continue;
    }

    const index = toIndex(canvasSize, point.x, point.y);

    if (visited.has(index)) {
      continue;
    }

    visited.add(index);

    if (!isColorWithinThreshold(pixels[index], sourceColor, threshold)) {
      continue;
    }

    points.push(point);
    queue.push(
      { x: point.x + 1, y: point.y },
      { x: point.x - 1, y: point.y },
      { x: point.x, y: point.y + 1 },
      { x: point.x, y: point.y - 1 },
    );
  }

  return points;
}

function getShiftedSelectionIndices(indices: number[], offset: Point, canvasSize: CanvasSize) {
  const shifted = new Set<number>();

  indices.forEach((index) => {
    const point = pointFromIndex(index, canvasSize);
    const x = point.x + offset.x;
    const y = point.y + offset.y;

    if (isInsideBoard(canvasSize, x, y)) {
      shifted.add(toIndex(canvasSize, x, y));
    }
  });

  return [...shifted].sort((a, b) => a - b);
}
function hexToRgba(color: string, alpha: number) {
  const normalized = normalizeHexColor(color) ?? "#1c1f23";
  const red = Number.parseInt(normalized.slice(1, 3), 16);
  const green = Number.parseInt(normalized.slice(3, 5), 16);
  const blue = Number.parseInt(normalized.slice(5, 7), 16);
  const colorAlpha = getColorAlphaPercent(normalized) / 100;
  return "rgba(" + red + ", " + green + ", " + blue + ", " + alpha * colorAlpha + ")";
}

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function hexToRgb(color: string) {
  const normalized = normalizeHexColor(color) ?? "#000000";
  return {
    red: Number.parseInt(normalized.slice(1, 3), 16),
    green: Number.parseInt(normalized.slice(3, 5), 16),
    blue: Number.parseInt(normalized.slice(5, 7), 16),
  };
}

function rgbToHex(red: number, green: number, blue: number) {
  return (
    "#" +
    [red, green, blue]
      .map((channel) => clampNumber(Math.round(channel), 0, 255).toString(16).padStart(2, "0"))
      .join("")
  );
}

function rgbToHsl(red: number, green: number, blue: number) {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;

  if (max === min) {
    return { hue: 0, saturation: 0, lightness: lightness * 100 };
  }

  const delta = max - min;
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue = 0;

  if (max === r) {
    hue = (g - b) / delta + (g < b ? 6 : 0);
  } else if (max === g) {
    hue = (b - r) / delta + 2;
  } else {
    hue = (r - g) / delta + 4;
  }

  return { hue: hue * 60, saturation: saturation * 100, lightness: lightness * 100 };
}

function hslToRgb(hue: number, saturation: number, lightness: number) {
  const h = (((hue % 360) + 360) % 360) / 360;
  const s = clampNumber(saturation, 0, 100) / 100;
  const l = clampNumber(lightness, 0, 100) / 100;

  if (s === 0) {
    const value = l * 255;
    return { red: value, green: value, blue: value };
  }

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hueToRgb = (tValue: number) => {
    let t = tValue;

    if (t < 0) {
      t += 1;
    }

    if (t > 1) {
      t -= 1;
    }

    if (t < 1 / 6) {
      return p + (q - p) * 6 * t;
    }

    if (t < 1 / 2) {
      return q;
    }

    if (t < 2 / 3) {
      return p + (q - p) * (2 / 3 - t) * 6;
    }

    return p;
  };

  return {
    red: hueToRgb(h + 1 / 3) * 255,
    green: hueToRgb(h) * 255,
    blue: hueToRgb(h - 1 / 3) * 255,
  };
}

function mixHue(from: number, to: number, amount: number) {
  const delta = ((((to - from) % 360) + 540) % 360) - 180;
  return (from + delta * clampNumber(amount, 0, 1) + 360) % 360;
}

function transformToneColor(color: string, mode: ToneMode, strength: number, hueShift: number) {
  const rgb = hexToRgb(color);
  const hsl = rgbToHsl(rgb.red, rgb.green, rgb.blue);
  const alpha = getColorAlphaPercent(color);
  const strengthRatio = clampNumber(strength, TONE_STRENGTH_MIN, TONE_STRENGTH_MAX) / TONE_STRENGTH_MAX;
  const hueRatio = clampNumber(hueShift, TONE_HUE_SHIFT_MIN, TONE_HUE_SHIFT_MAX) / 100;
  const hueAmount = hueRatio * (0.12 + strengthRatio * 0.58);

  if (mode === "shadow") {
    const nextRgb = hslToRgb(
      mixHue(hsl.hue, 235, hueAmount),
      clampNumber(hsl.saturation + strength * 0.34 + hueShift * 0.08, 0, 100),
      clampNumber(hsl.lightness - strength * (0.72 + (100 - hsl.lightness) / 260), 3, 96),
    );
    return withColorAlpha(rgbToHex(nextRgb.red, nextRgb.green, nextRgb.blue), alpha);
  }

  const nextRgb = hslToRgb(
    mixHue(hsl.hue, 34, hueAmount),
    clampNumber(hsl.saturation + (hsl.lightness > 74 ? -strength * 0.1 : strength * 0.24), 0, 100),
    clampNumber(hsl.lightness + strength * (0.72 + (100 - hsl.lightness) / 210), 4, 98),
  );
  return withColorAlpha(rgbToHex(nextRgb.red, nextRgb.green, nextRgb.blue), alpha);
}

function drawTransparencyBackground(context: CanvasRenderingContext2D, canvasSize: CanvasSize) {
  const tile = CANVAS_RENDER_SIZE / Math.max(1, canvasSize / GRID_INTERVAL);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, CANVAS_RENDER_SIZE, CANVAS_RENDER_SIZE);

  for (let y = 0; y < CANVAS_RENDER_SIZE; y += tile) {
    for (let x = 0; x < CANVAS_RENDER_SIZE; x += tile) {
      context.fillStyle = (x / tile + y / tile) % 2 === 0 ? "#f6f8fb" : "#e7edf3";
      context.fillRect(x, y, tile, tile);
    }
  }
}

function drawTransparencyCellBackground(context: CanvasRenderingContext2D, point: Point, cell: number) {
  context.fillStyle =
    (Math.floor(point.x / GRID_INTERVAL) + Math.floor(point.y / GRID_INTERVAL)) % 2 === 0 ? "#f6f8fb" : "#e7edf3";
  context.fillRect(point.x * cell, point.y * cell, cell, cell);
}

function drawTransparentCellMark(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  cell: number,
  strong = false,
) {
  context.fillStyle = strong ? "rgba(255, 255, 255, 0.72)" : "rgba(255, 255, 255, 0.48)";
  context.fillRect(x, y, cell, cell);
  context.strokeStyle = strong ? "rgba(232, 72, 85, 0.92)" : "rgba(232, 72, 85, 0.62)";
  context.lineWidth = Math.max(1, Math.min(3, cell * 0.12));
  context.beginPath();
  context.moveTo(x + Math.max(1, cell * 0.18), y + Math.max(1, cell * 0.18));
  context.lineTo(x + cell - Math.max(1, cell * 0.18), y + cell - Math.max(1, cell * 0.18));
  context.stroke();
}

function drawSelectionMarchingAnts(
  context: CanvasRenderingContext2D,
  indices: number[],
  canvasSize: CanvasSize,
  cell: number,
  dashOffset: number,
) {
  if (indices.length === 0) {
    return;
  }

  const selected = new Set(indices);
  const buildPath = () => {
    context.beginPath();

    indices.forEach((index) => {
      const point = pointFromIndex(index, canvasSize);
      const x = point.x * cell;
      const y = point.y * cell;
      const neighbors = [
        { index: isInsideBoard(canvasSize, point.x, point.y - 1) ? toIndex(canvasSize, point.x, point.y - 1) : -1, edge: "top" },
        { index: isInsideBoard(canvasSize, point.x + 1, point.y) ? toIndex(canvasSize, point.x + 1, point.y) : -1, edge: "right" },
        { index: isInsideBoard(canvasSize, point.x, point.y + 1) ? toIndex(canvasSize, point.x, point.y + 1) : -1, edge: "bottom" },
        { index: isInsideBoard(canvasSize, point.x - 1, point.y) ? toIndex(canvasSize, point.x - 1, point.y) : -1, edge: "left" },
      ];

      neighbors.forEach((neighbor) => {
        if (neighbor.index >= 0 && selected.has(neighbor.index)) {
          return;
        }

        if (neighbor.edge === "top") {
          context.moveTo(x, y);
          context.lineTo(x + cell, y);
        } else if (neighbor.edge === "right") {
          context.moveTo(x + cell, y);
          context.lineTo(x + cell, y + cell);
        } else if (neighbor.edge === "bottom") {
          context.moveTo(x + cell, y + cell);
          context.lineTo(x, y + cell);
        } else {
          context.moveTo(x, y + cell);
          context.lineTo(x, y);
        }
      });
    });
  };

  context.save();
  context.lineWidth = Math.max(1, Math.min(2, cell * 0.08));
  context.lineCap = "butt";
  context.lineJoin = "miter";
  context.setLineDash([Math.max(3, cell * 0.28), Math.max(3, cell * 0.28)]);

  buildPath();
  context.strokeStyle = "#ffffff";
  context.lineDashOffset = -dashOffset;
  context.stroke();

  buildPath();
  context.strokeStyle = "#111111";
  context.lineDashOffset = Math.max(3, cell * 0.28) - dashOffset;
  context.stroke();
  context.restore();
}

function drawSelectionMovePreview(
  context: CanvasRenderingContext2D,
  moveState: SelectionMoveState,
  canvasSize: CanvasSize,
  cell: number,
) {
  const offset = moveState.offset;

  if (offset.x === 0 && offset.y === 0) {
    return;
  }

  context.save();
  moveState.sourceIndices.forEach((index) => {
    const point = pointFromIndex(index, canvasSize);
    drawTransparencyCellBackground(context, point, cell);
  });

  moveState.sourcePixels.forEach((pixel) => {
    const x = pixel.x + offset.x;
    const y = pixel.y + offset.y;

    if (!pixel.color || !isInsideBoard(canvasSize, x, y)) {
      return;
    }

    drawTransparencyCellBackground(context, { x, y }, cell);
    context.fillStyle = pixel.color;
    context.fillRect(x * cell, y * cell, cell, cell);
  });
  context.restore();
}
function createProjectFile(canvasSize: CanvasSize, layers: PixelLayer[], activeLayerId: string): ProjectFile {
  return {
    version: PROJECT_FILE_VERSION,
    canvasSize,
    activeLayerId,
    layers: layers.map((layer) => ({
      id: layer.id,
      name: layer.name,
      visible: layer.visible,
      pixels: serializePixels(layer.pixels),
    })),
  };
}

function parseProjectFile(value: unknown): StoredRoomState | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as { version?: unknown; activeLayerId?: unknown; canvasSize?: unknown; layers?: unknown; pixels?: unknown };
  const canvasSize = safeCanvasSize(candidate.canvasSize);

  if (candidate.version === LEGACY_PROJECT_FILE_VERSION) {
    const pixels = parsePixelMap(candidate.pixels, canvasSize);
    return pixels ? normalizeRoomState(canvasSize, createDefaultLayers(canvasSize, pixels)) : null;
  }

  if (candidate.version !== PROJECT_FILE_VERSION || !Array.isArray(candidate.layers)) {
    return null;
  }

  const layers: PixelLayer[] = [];
  const usedIds = new Set<string>();

  for (const [index, item] of candidate.layers.entries()) {
    if (!item || typeof item !== "object") {
      return null;
    }

    const layer = item as ProjectLayerFile;
    const pixels = parsePixelMap(layer.pixels, canvasSize);

    if (!pixels) {
      return null;
    }

    layers.push({
      id: sanitizeLayerId(layer.id, "layer-" + (index + 1), usedIds),
      name: sanitizeLayerName(layer.name, index),
      visible: layer.visible !== false,
      pixels,
    });
  }

  return normalizeRoomState(canvasSize, layers, candidate.activeLayerId);
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readStoredRoomSession(roomId: string): RoomSession | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const value: unknown = JSON.parse(
      window.sessionStorage.getItem(STORAGE_ROOM_SESSION) ?? "null",
    );

    if (!isObjectRecord(value) || value.roomId !== roomId) {
      return null;
    }

    if (
      typeof value.channelSecret !== "string" ||
      value.channelSecret.length < 32 ||
      (value.accessMode !== "link" && value.accessMode !== "password") ||
      (value.roomPassword !== null && typeof value.roomPassword !== "string") ||
      typeof value.sessionToken !== "string" ||
      typeof value.participantId !== "string"
    ) {
      return null;
    }

    return value as RoomSession;
  } catch {
    return null;
  }
}

function parseRoomApiSnapshot(value: unknown): StoredRoomState | null {
  if (!isObjectRecord(value) || !isCanvasSize(value.canvasSize) || !Array.isArray(value.layers)) {
    return null;
  }

  const canvasSize = value.canvasSize;
  const usedIds = new Set<string>();
  const layers: PixelLayer[] = [];

  for (const [index, item] of value.layers.entries()) {
    if (!isObjectRecord(item)) {
      return null;
    }

    const pixels = parsePixelMap(item.pixels, canvasSize);

    if (!pixels) {
      return null;
    }

    layers.push({
      id: sanitizeLayerId(item.id, "layer-" + (index + 1), usedIds),
      name: sanitizeLayerName(item.name, index),
      visible: item.visible !== false,
      pixels,
    });
  }

  if (layers.length === 0) {
    return null;
  }

  return normalizeRoomState(canvasSize, layers, value.activeLayerId);
}

async function requestRoomApi(url: string, init: RequestInit) {
  const response = await fetch(url, init);
  const value: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      isObjectRecord(value) &&
      isObjectRecord(value.error) &&
      typeof value.error.message === "string"
        ? value.error.message
        : "The room request failed.";

    throw new Error(message);
  }

  if (
    !isObjectRecord(value) ||
    !isObjectRecord(value.room) ||
    !isObjectRecord(value.participant) ||
    typeof value.room.id !== "string" ||
    typeof value.room.channelSecret !== "string" ||
    (value.room.accessMode !== "link" && value.room.accessMode !== "password") ||
    (value.room.password !== null && typeof value.room.password !== "string") ||
    typeof value.room.maxParticipants !== "number" ||
    typeof value.participant.id !== "string" ||
    typeof value.participant.displayName !== "string" ||
    typeof value.participant.userColor !== "string" ||
    typeof value.participant.sessionToken !== "string"
  ) {
    throw new Error("The room server returned an invalid response.");
  }

  return value as RoomApiResult;
}

function downloadBlob(fileName: string, blob: Blob) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.download = fileName;
  link.href = url;
  link.click();
  URL.revokeObjectURL(url);
}

export default function PixelStudio() {
  const [clientId] = useState(getInitialClientId);
  const [initialRoomId] = useState(readInitialRoomId);
  const [initialRoomState] = useState(() => readStoredRoomState(initialRoomId));
  const [activeRoomId, setActiveRoomId] = useState(initialRoomId);
  const [roomInput, setRoomInput] = useState(initialRoomId);
  const [roomSession, setRoomSession] = useState<RoomSession | null>(() =>
    readStoredRoomSession(initialRoomId),
  );
  const [roomAccessMode, setRoomAccessMode] = useState<RoomAccessMode>(
    roomSession?.accessMode ?? "link",
  );
  const [roomPassword, setRoomPassword] = useState(
    roomSession?.roomPassword ?? "",
  );
  const [canvasSize, setCanvasSize] = useState<CanvasSize>(initialRoomState.canvasSize);
  const [newRoomCanvasSize, setNewRoomCanvasSize] = useState<CanvasSize>(DEFAULT_CANVAS_SIZE);
  const [layers, setLayers] = useState<PixelLayer[]>(initialRoomState.layers);
  const [activeLayerId, setActiveLayerId] = useState(initialRoomState.activeLayerId);
  const [userName, setUserName] = useState(() => readInitialUserName(clientId));
  const [activeTool, setActiveTool] = useState<ToolMode>("pencil");
  const [openToolGroupId, setOpenToolGroupId] = useState<string | null>(null);
  const [toneMode, setToneMode] = useState<ToneMode>("shadow");
  const [toneStrength, setToneStrength] = useState(16);
  const [toneHueShift, setToneHueShift] = useState(55);
  const [brushSize, setBrushSize] = useState(readStoredBrushSize);
  const [isShapeFilled, setIsShapeFilled] = useState(false);
  const [isPaletteDeleteMode, setIsPaletteDeleteMode] = useState(false);
  const [wandThreshold, setWandThreshold] = useState(0);
  const [wandMode, setWandMode] = useState<WandMode>("all");
  const [selectionIndices, setSelectionIndices] = useState<number[]>([]);
  const [selectionPreviewIndices, setSelectionPreviewIndices] = useState<number[]>([]);
  const [polygonLassoPoints, setPolygonLassoPoints] = useState<Point[]>([]);
  const [selectionMoveOffset, setSelectionMoveOffset] = useState<Point | null>(null);
  const [selectionMarchOffset, setSelectionMarchOffset] = useState(0);
  const [selectedColor, setSelectedColor] = useState<PixelColor>(PALETTE[0]);
  const [newPaletteColor, setNewPaletteColor] = useState<string>(PALETTE[0]);
  const [palette, setPalette] = useState<string[]>(readStoredPalette);
  const [previewCells, setPreviewCells] = useState<Point[]>([]);
  const [hoverCell, setHoverCell] = useState<Point | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [zoom, setZoom] = useState(readStoredZoom);
  const [exportScale, setExportScale] = useState(readStoredExportScale);
  const [, setUndoDepth] = useState(0);
  const [, setRedoDepth] = useState(0);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [remoteCursors, setRemoteCursors] = useState<Record<string, CursorPayload>>({});
  const [connectionState, setConnectionState] = useState<ConnectionState>(() =>
    roomSession && hasSupabaseEnv() ? "connecting" : "offline",
  );
  const [copyLabel, setCopyLabel] = useState("コピー");
  const [fileStatus, setFileStatus] = useState("");
  const [roomStatus, setRoomStatus] = useState("");
  const [isRoomBusy, setIsRoomBusy] = useState(false);

  const canvasViewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toolMenuRef = useRef<HTMLDivElement | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const realtimeSenderIdRef = useRef("");
  const canvasSizeRef = useRef(canvasSize);
  const layersRef = useRef(layers);
  const activeLayerIdRef = useRef(activeLayerId);
  const pixelsRef = useRef(getActiveLayer(initialRoomState.layers, initialRoomState.activeLayerId).pixels);
  const paletteRef = useRef(palette);
  const userNameRef = useRef(userName);
  const historyRef = useRef<HistoryOperation[]>([]);
  const redoHistoryRef = useRef<HistoryOperation[]>([]);
  const strokeChangesRef = useRef<Map<string, HistoryChange>>(new Map());
  const strokeBasePixelsRef = useRef<PixelColor[] | null>(null);
  const selectionMaskRef = useRef<Set<number>>(new Set());
  const selectionCombineRef = useRef<SelectionCombineMode>("replace");
  const lassoPathRef = useRef<Point[]>([]);
  const selectionMoveRef = useRef<SelectionMoveState | null>(null);
  const isPointerDownRef = useRef(false);
  const dragStartRef = useRef<Point | null>(null);
  const dragEndRef = useRef<Point | null>(null);
  const lastPaintedPointRef = useRef<Point | null>(null);
  const panStateRef = useRef<{
    pointerId?: number;
    clientX: number;
    clientY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const pendingZoomFocusRef = useRef<{
    clientX: number;
    clientY: number;
    ratioX: number;
    ratioY: number;
  } | null>(null);
  const lastCursorSentRef = useRef(0);
  const roomSessionRef = useRef<RoomSession | null>(roomSession);
  const pendingPixelChangesRef = useRef<Map<string, PixelChange>>(new Map());
  const pixelPersistTimerRef = useRef<number | null>(null);
  const pixelPersistInFlightRef = useRef(false);
  const flushPixelChangesRef = useRef<() => void>(() => {});

  const userColor = useMemo(() => getUserColor(clientId), [clientId]);
  const displayName = userName.trim() || "Guest " + clientId.slice(0, 4);
  const supabaseReady = hasSupabaseEnv();
  const selectedColorLabel = selectedColor ?? "透明";
  const selectedColorAlpha = getColorAlphaPercent(selectedColor);
  const editablePaletteColor = normalizeHexColor(newPaletteColor) ?? selectedColor ?? PALETTE[0];
  const editablePaletteAlpha = getColorAlphaPercent(editablePaletteColor);
  const toneModeLabel = toneMode === "shadow" ? "影" : "光";
  const hasSelection = selectionIndices.length > 0;
  const selectionCount = selectionIndices.length;
  const toneBaseColor = selectedColor ?? PALETTE[0];
  const tonePreviewColor = transformToneColor(toneBaseColor, toneMode, toneStrength, toneHueShift);
  const localPeer = useMemo(
    () => ({ id: clientId, name: displayName, color: userColor }),
    [clientId, displayName, userColor],
  );
  const visiblePeers = supabaseReady ? (peers.length > 0 ? peers : [localPeer]) : [localPeer];
  const activeLayer = useMemo(() => getActiveLayer(layers, activeLayerId), [activeLayerId, layers]);
  const pixels = activeLayer.pixels;
  const displayCanvasSize = CANVAS_RENDER_SIZE * zoom;
  const zoomPercent = Math.round(zoom * 100);

  const selectTool = useCallback(
    (tool: ToolMode) => {
      if (isShapeTool(tool) && activeTool === tool) {
        setIsShapeFilled((current) => !current);
      } else {
        setActiveTool(tool);
      }

      if (tool !== "select-polygon") {
        setPolygonLassoPoints([]);
        setSelectionPreviewIndices([]);
      }

      setIsPaletteDeleteMode(false);
      setOpenToolGroupId(null);
    },
    [activeTool],
  );
  const selectToolGroup = useCallback(
    (groupId: string, tools: ToolMode[]) => {
      if (tools.length === 1) {
        selectTool(tools[0]);
        return;
      }

      setOpenToolGroupId((current) => (current === groupId ? null : groupId));
    },
    [selectTool],
  );

  useEffect(() => {
    if (!openToolGroupId) {
      return;
    }

    const handleDocumentPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && toolMenuRef.current?.contains(event.target)) {
        return;
      }

      setOpenToolGroupId(null);
    };

    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenToolGroupId(null);
      }
    };

    document.addEventListener("pointerdown", handleDocumentPointerDown);
    document.addEventListener("keydown", handleDocumentKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handleDocumentPointerDown);
      document.removeEventListener("keydown", handleDocumentKeyDown);
    };
  }, [openToolGroupId]);

  const inviteUrl = useMemo(() => {
    if (typeof window === "undefined") {
      return "";
    }

    const url = new URL(window.location.href);
    url.searchParams.set("room", activeRoomId);
    return url.toString();
  }, [activeRoomId]);


  const connectionText = useMemo(() => {
    if (!supabaseReady) {
      return "ローカル";
    }

    if (connectionState === "online") {
      return "同期中";
    }

    if (connectionState === "connecting") {
      return "接続中";
    }

    if (connectionState === "error") {
      return "再接続待ち";
    }

    return "未接続";
  }, [connectionState, supabaseReady]);

  const replaceSelectionIndices = useCallback((indices: number[]) => {
    const size = canvasSizeRef.current;
    const next = new Set<number>();

    indices.forEach((index) => {
      if (Number.isInteger(index) && index >= 0 && index < getPixelCount(size)) {
        next.add(index);
      }
    });

    const sorted = [...next].sort((a, b) => a - b);
    selectionMaskRef.current = new Set(sorted);
    setSelectionIndices(sorted);
  }, []);

  const clearSelection = useCallback(() => {
    replaceSelectionIndices([]);
    setSelectionPreviewIndices([]);
    setPolygonLassoPoints([]);
    lassoPathRef.current = [];
    selectionMoveRef.current = null;
    setSelectionMoveOffset(null);
  }, [replaceSelectionIndices]);

  const applySelectionPoints = useCallback(
    (points: Point[], mode: SelectionCombineMode) => {
      const size = canvasSizeRef.current;
      const incoming = new Set(pointsToSelectionIndices(points, size));
      const next = mode === "replace" ? new Set<number>() : new Set(selectionMaskRef.current);

      if (mode === "subtract") {
        incoming.forEach((index) => next.delete(index));
      } else {
        incoming.forEach((index) => next.add(index));
      }

      replaceSelectionIndices([...next]);
      setSelectionPreviewIndices([]);
    },
    [replaceSelectionIndices],
  );

  const setSelectionPreviewFromPoints = useCallback((points: Point[]) => {
    setSelectionPreviewIndices(pointsToSelectionIndices(points, canvasSizeRef.current));
  }, []);

  const filterPointsBySelection = useCallback((points: Point[]) => {
    const selected = selectionMaskRef.current;

    if (selected.size === 0) {
      return points;
    }

    const size = canvasSizeRef.current;
    return points.filter((point) => isInsideBoard(size, point.x, point.y) && selected.has(toIndex(size, point.x, point.y)));
  }, []);

  const isCellSelected = useCallback((point: Point) => {
    const size = canvasSizeRef.current;
    return isInsideBoard(size, point.x, point.y) && selectionMaskRef.current.has(toIndex(size, point.x, point.y));
  }, []);
  const resetHistory = useCallback(() => {
    historyRef.current = [];
    redoHistoryRef.current = [];
    strokeChangesRef.current.clear();
    setUndoDepth(0);
    setRedoDepth(0);
  }, []);

  const pushHistory = useCallback(
    (changes: HistoryChange[], selectionState?: { before: number[]; after: number[] }) => {
      const filtered = changes.filter((change) => change.before !== change.after);

      if (filtered.length === 0 && !selectionState) {
        return;
      }

      historyRef.current = [
        ...historyRef.current,
        {
          changes: filtered,
          selectionBefore: selectionState?.before,
          selectionAfter: selectionState?.after,
        },
      ].slice(-MAX_HISTORY);
      redoHistoryRef.current = [];
      setUndoDepth(historyRef.current.length);
      setRedoDepth(0);
    },
    [],
  );

  const replaceLayers = useCallback((nextLayersValue: PixelLayer[], preferredActiveLayerId = activeLayerIdRef.current) => {
    const nextLayers = nextLayersValue.length > 0 ? nextLayersValue : createDefaultLayers(canvasSizeRef.current);
    const nextActiveLayer = getActiveLayer(nextLayers, preferredActiveLayerId);

    layersRef.current = nextLayers;
    activeLayerIdRef.current = nextActiveLayer.id;
    pixelsRef.current = nextActiveLayer.pixels;
    setLayers(nextLayers);
    setActiveLayerId(nextActiveLayer.id);
  }, []);

  const selectLayer = useCallback((layerId: string) => {
    const layer = layersRef.current.find((item) => item.id === layerId);

    if (!layer) {
      return;
    }

    activeLayerIdRef.current = layer.id;
    pixelsRef.current = layer.pixels;
    setActiveLayerId(layer.id);
  }, []);

  const replacePixels = useCallback(
    (nextPixels: PixelColor[]) => {
      const layerId = activeLayerIdRef.current;
      const nextLayers = layersRef.current.map((layer) =>
        layer.id === layerId ? { ...layer, pixels: nextPixels } : layer,
      );
      replaceLayers(nextLayers, layerId);
    },
    [replaceLayers],
  );

  const replaceRoomState = useCallback(
    (nextCanvasSize: CanvasSize, nextLayers: PixelLayer[], nextActiveLayerId?: string) => {
      const nextState = normalizeRoomState(nextCanvasSize, nextLayers, nextActiveLayerId);
      const active = getActiveLayer(nextState.layers, nextState.activeLayerId);

      canvasSizeRef.current = nextState.canvasSize;
      layersRef.current = nextState.layers;
      activeLayerIdRef.current = active.id;
      pixelsRef.current = active.pixels;
      setCanvasSize(nextState.canvasSize);
      setLayers(nextState.layers);
      setActiveLayerId(active.id);
      replaceSelectionIndices([]);
      setSelectionPreviewIndices([]);
      setPolygonLassoPoints([]);
      selectionMoveRef.current = null;
      setSelectionMoveOffset(null);
    },
    [replaceSelectionIndices],
  );

  const sendRealtime = useCallback((event: string, payload: unknown) => {
    const channel = channelRef.current;

    if (!channel) {
      return;
    }

    void channel.send({
      type: "broadcast",
      event,
      payload,
    });
  }, []);
  const flushPendingPixelChanges = useCallback(async () => {
    if (pixelPersistInFlightRef.current) {
      return;
    }

    const session = roomSessionRef.current;

    if (!session || pendingPixelChangesRef.current.size === 0) {
      return;
    }

    const changes = [...pendingPixelChangesRef.current.values()];
    pendingPixelChangesRef.current.clear();
    pixelPersistInFlightRef.current = true;
    let retryDelay = PIXEL_PERSIST_DEBOUNCE_MS;

    try {
      const response = await fetch(
        "/api/rooms/" + encodeURIComponent(session.roomId) + "/changes",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: session.participantId,
            sessionToken: session.sessionToken,
            changes,
          }),
        },
      );

      if (!response.ok) {
        throw new Error("Pixel persistence failed.");
      }
    } catch {
      retryDelay = 1_000;
      if (roomSessionRef.current?.sessionToken === session.sessionToken) {
        changes.forEach((change) => {
          const key =
            (change.layerId ?? "layer-1") + ":" + change.x + ":" + change.y;

          if (!pendingPixelChangesRef.current.has(key)) {
            pendingPixelChangesRef.current.set(key, change);
          }
        });
        setFileStatus("Changes are waiting to be saved.");
      }
    } finally {
      pixelPersistInFlightRef.current = false;

      if (pendingPixelChangesRef.current.size > 0) {
        pixelPersistTimerRef.current = window.setTimeout(() => {
          pixelPersistTimerRef.current = null;
          flushPixelChangesRef.current();
        }, retryDelay);
      }
    }
  }, []);

  useEffect(() => {
    flushPixelChangesRef.current = () => {
      void flushPendingPixelChanges();
    };

    return () => {
      if (pixelPersistTimerRef.current) {
        window.clearTimeout(pixelPersistTimerRef.current);
      }
    };
  }, [flushPendingPixelChanges]);

  const queuePixelPersistence = useCallback((changes: PixelChange[]) => {
    if (!roomSessionRef.current || changes.length === 0) {
      return;
    }

    changes.forEach((change) => {
      const key =
        (change.layerId ?? "layer-1") + ":" + change.x + ":" + change.y;
      pendingPixelChangesRef.current.set(key, change);
    });

    if (pixelPersistTimerRef.current || pixelPersistInFlightRef.current) {
      return;
    }

    pixelPersistTimerRef.current = window.setTimeout(() => {
      pixelPersistTimerRef.current = null;
      flushPixelChangesRef.current();
    }, PIXEL_PERSIST_DEBOUNCE_MS);
  }, []);

  const publishPixelBatch = useCallback(
    (changes: PixelChange[], operation: string) => {
      if (changes.length === 0) {
        return;
      }

      sendRealtime("batch", {
        changes,
        clientId,
        senderId: realtimeSenderIdRef.current,
        userName: displayName,
        operation,
        at: Date.now(),
      } satisfies BatchPayload);
      queuePixelPersistence(changes);
    },
    [clientId, displayName, queuePixelPersistence, sendRealtime],
  );

  const persistLayers = useCallback((nextLayers: PixelLayer[]) => {
    const session = roomSessionRef.current;

    if (!session) {
      return;
    }

    void fetch(
      "/api/rooms/" + encodeURIComponent(session.roomId) + "/layers",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          participantId: session.participantId,
          sessionToken: session.sessionToken,
          layers: nextLayers.map((layer) => ({
            id: layer.id,
            name: layer.name,
            visible: layer.visible,
          })),
        }),
      },
    ).then((response) => {
      if (!response.ok) {
        setFileStatus("Layer changes could not be saved.");
      }
    }).catch(() => {
      setFileStatus("Layer changes could not be saved.");
    });
  }, []);
  const broadcastLayers = useCallback(
    (nextLayers: PixelLayer[], operation: string) => {
      sendRealtime("layers", {
        canvasSize: canvasSizeRef.current,
        layers: nextLayers,
        clientId,
        senderId: realtimeSenderIdRef.current,
        operation,
        at: Date.now(),
      } satisfies LayersPayload);
    },
    [clientId, sendRealtime],
  );

  const applyRemoteLayers = useCallback(
    (payload: LayersPayload) => {
      const nextCanvasSize = safeCanvasSize(payload.canvasSize);
      const nextLayers = sanitizeLayers(payload.layers, nextCanvasSize);

      if (!nextLayers) {
        return;
      }

      if (nextCanvasSize !== canvasSizeRef.current) {
        replaceRoomState(nextCanvasSize, nextLayers, activeLayerIdRef.current);
        resetHistory();
        return;
      }

      replaceLayers(nextLayers, activeLayerIdRef.current);

      if (payload.operation === "delete-layer") {
        resetHistory();
      }
    },
    [replaceLayers, replaceRoomState, resetHistory],
  );

  const replacePalette = useCallback((nextPaletteValue: unknown) => {
    const nextPalette = sanitizePalette(nextPaletteValue);
    paletteRef.current = nextPalette;
    setPalette(nextPalette);
    setSelectedColor((current) => {
      if (current === null) {
        return current;
      }

      return nextPalette.includes(current) ? current : nextPalette[0];
    });
  }, []);

  const applyRemoteChanges = useCallback(
    (changes: PixelChange[]) => {
      const size = canvasSizeRef.current;
      const fallbackLayerId = layersRef.current[0]?.id ?? "layer-1";
      let nextLayers = layersRef.current.map((layer) => ({ ...layer, pixels: [...layer.pixels] }));
      let hasChanges = false;

      const getWritableLayer = (layerId: string) => {
        let layer = nextLayers.find((item) => item.id === layerId);

        if (!layer) {
          layer = createPixelLayer(size, "Layer " + (nextLayers.length + 1), createEmptyPixels(size), layerId, true);
          nextLayers = [layer, ...nextLayers];
        }

        return layer;
      };

      changes.forEach((change) => {
        const color = normalizePixelValue(change.color);
        const layerId = typeof change.layerId === "string" ? change.layerId : fallbackLayerId;

        if (!isInsideBoard(size, change.x, change.y) || color === undefined) {
          return;
        }

        const index = toIndex(size, change.x, change.y);
        const layer = getWritableLayer(layerId);

        if (layer.pixels[index] === color) {
          return;
        }

        layer.pixels[index] = color;
        hasChanges = true;
      });

      if (hasChanges) {
        replaceLayers(nextLayers, activeLayerIdRef.current);
      }
    },
    [replaceLayers],
  );

  const commitCells = useCallback(
    (
      points: Point[],
      color: PixelColor,
      options: { recordHistory?: boolean; broadcast?: boolean; operation?: string; blend?: boolean; respectSelection?: boolean } = {},
    ) => {
      const size = canvasSizeRef.current;
      const normalizedColor = color === null ? EMPTY_PIXEL : normalizeHexColor(color ?? "");

      if (color !== null && !normalizedColor) {
        return [];
      }

      const layerId = activeLayerIdRef.current;
      const strokeBasePixels = options.recordHistory === false ? strokeBasePixelsRef.current : null;
      const next = [...pixelsRef.current];
      const changes: HistoryChange[] = [];
      const batchChanges: PixelChange[] = [];
      const seen = new Set<number>();

      points.forEach((point) => {
        if (!isInsideBoard(size, point.x, point.y)) {
          return;
        }

        const index = toIndex(size, point.x, point.y);

        if (options.respectSelection !== false && selectionMaskRef.current.size > 0 && !selectionMaskRef.current.has(index)) {
          return;
        }

        const before = strokeBasePixels ? strokeBasePixels[index] : next[index];
        const after = options.blend && normalizedColor ? blendSourceOver(before, normalizedColor) : normalizedColor;

        if (seen.has(index) || next[index] === after) {
          return;
        }

        seen.add(index);
        changes.push({
          layerId,
          x: point.x,
          y: point.y,
          before,
          after,
        });
        batchChanges.push({ layerId, x: point.x, y: point.y, color: after });
        next[index] = after;
      });

      if (changes.length === 0) {
        return [];
      }

      replacePixels(next);

      if (options.recordHistory !== false) {
        pushHistory(changes);
      }

      if (options.broadcast !== false) {
        publishPixelBatch(batchChanges, options.operation ?? activeTool);
      }

      return changes;
    },
    [activeTool, publishPixelBatch, pushHistory, replacePixels],
  );

  const commitTransformedCells = useCallback(
    (
      points: Point[],
      transform: (currentColor: PixelColor, point: Point) => PixelColor,
      options: { recordHistory?: boolean; broadcast?: boolean; operation?: string; blend?: boolean; respectSelection?: boolean } = {},
    ) => {
      const size = canvasSizeRef.current;
      const layerId = activeLayerIdRef.current;
      const strokeBasePixels = options.recordHistory === false ? strokeBasePixelsRef.current : null;
      const next = [...pixelsRef.current];
      const changes: HistoryChange[] = [];
      const batchChanges: PixelChange[] = [];
      const seen = new Set<number>();

      points.forEach((point) => {
        if (!isInsideBoard(size, point.x, point.y)) {
          return;
        }

        const index = toIndex(size, point.x, point.y);

        if (options.respectSelection !== false && selectionMaskRef.current.size > 0 && !selectionMaskRef.current.has(index)) {
          return;
        }

        if (seen.has(index)) {
          return;
        }

        const before = strokeBasePixels ? strokeBasePixels[index] : next[index];
        const transformedColor = transform(before, point);
        const after = transformedColor === null ? EMPTY_PIXEL : normalizeHexColor(transformedColor ?? "");

        if ((transformedColor !== null && !after) || next[index] === after) {
          return;
        }

        seen.add(index);
        changes.push({
          layerId,
          x: point.x,
          y: point.y,
          before,
          after,
        });
        batchChanges.push({ layerId, x: point.x, y: point.y, color: after });
        next[index] = after;
      });

      if (changes.length === 0) {
        return [];
      }

      replacePixels(next);

      if (options.recordHistory !== false) {
        pushHistory(changes);
      }

      if (options.broadcast !== false) {
        publishPixelBatch(batchChanges, options.operation ?? "transform");
      }

      return changes;
    },
    [publishPixelBatch, pushHistory, replacePixels],
  );

  const recordStrokeChanges = useCallback((changes: HistoryChange[]) => {
    const size = canvasSizeRef.current;

    changes.forEach((change) => {
      const index = toIndex(size, change.x, change.y);
      const key = change.layerId + ":" + index;
      const existing = strokeChangesRef.current.get(key);

      strokeChangesRef.current.set(key, {
        layerId: change.layerId,
        x: change.x,
        y: change.y,
        before: existing ? existing.before : change.before,
        after: change.after,
      });
    });
  }, []);

  const paintPencilTo = useCallback(
    (point: Point) => {
      const size = canvasSizeRef.current;
      const from = lastPaintedPointRef.current ?? point;
      const strokePoints = expandPointsForBrush(getLinePoints(from, point, size), brushSize, size);
      const changes =
        activeTool === "tone"
          ? commitTransformedCells(
              strokePoints,
              (currentColor) => {
                if (!currentColor) {
                  return EMPTY_PIXEL;
                }

                return transformToneColor(currentColor, toneMode, toneStrength, toneHueShift);
              },
              {
                recordHistory: false,
                operation: "tone-" + toneMode,
              },
            )
          : commitCells(strokePoints, activeTool === "eraser" ? EMPTY_PIXEL : selectedColor, {
              recordHistory: false,
              operation: activeTool,
              blend: activeTool === "pencil",
            });

      recordStrokeChanges(changes);
      lastPaintedPointRef.current = point;
    },
    [
      activeTool,
      commitCells,
      commitTransformedCells,
      recordStrokeChanges,
      selectedColor,
      brushSize,
      toneHueShift,
      toneMode,
      toneStrength,
    ],
  );

  const finishPencilStroke = useCallback(() => {
    const changes = [...strokeChangesRef.current.values()];

    if (changes.length > 0) {
      pushHistory(changes);
    }

    strokeChangesRef.current.clear();
    strokeBasePixelsRef.current = null;
  }, [pushHistory]);

  const fillFrom = useCallback(
    (point: Point) => {
      const size = canvasSizeRef.current;
      if (selectionMaskRef.current.size > 0 && !selectionMaskRef.current.has(toIndex(size, point.x, point.y))) {
        return;
      }

      const points = getFillPoints(pixelsRef.current, point, size);
      commitCells(points, selectedColor, { operation: "fill", blend: true });
    },
    [commitCells, selectedColor],
  );

  const pickColorFrom = useCallback((point: Point) => {
    const size = canvasSizeRef.current;
    const color = compositePixelAt(layersRef.current, toIndex(size, point.x, point.y));
    setSelectedColor(color);

    if (color) {
      setNewPaletteColor(color);
    }
  }, []);

  const beginSelectionMove = useCallback((origin: Point) => {
    const size = canvasSizeRef.current;
    const sourceIndices = [...selectionMaskRef.current];

    if (sourceIndices.length === 0) {
      return false;
    }

    const sourcePixels = sourceIndices
      .map((index) => {
        const point = pointFromIndex(index, size);
        return { ...point, color: pixelsRef.current[index] } satisfies PixelChange;
      })
      .filter((pixel) => pixel.color !== null);

    selectionMoveRef.current = {
      origin,
      sourceIndices,
      sourcePixels,
      offset: { x: 0, y: 0 },
    };
    setSelectionMoveOffset({ x: 0, y: 0 });
    setSelectionPreviewIndices([]);
    return true;
  }, []);

  const updateSelectionMove = useCallback((point: Point) => {
    const moveState = selectionMoveRef.current;

    if (!moveState) {
      return;
    }

    const offset = {
      x: point.x - moveState.origin.x,
      y: point.y - moveState.origin.y,
    };
    moveState.offset = offset;
    setSelectionMoveOffset(offset);
  }, []);

  const finishSelectionMove = useCallback(() => {
    const moveState = selectionMoveRef.current;

    if (!moveState) {
      return;
    }

    selectionMoveRef.current = null;
    setSelectionMoveOffset(null);

    const size = canvasSizeRef.current;
    const offset = moveState.offset;
    const movedSelection = getShiftedSelectionIndices(moveState.sourceIndices, offset, size);
    replaceSelectionIndices(movedSelection);

    if (offset.x === 0 && offset.y === 0) {
      return;
    }

    const layerId = activeLayerIdRef.current;
    const beforePixels = pixelsRef.current;
    const next = [...beforePixels];
    const changeMap = new Map<number, HistoryChange>();

    const setPixelAtIndex = (index: number, color: PixelColor) => {
      if (index < 0 || index >= next.length || next[index] === color) {
        return;
      }

      const point = pointFromIndex(index, size);
      const existing = changeMap.get(index);
      next[index] = color;
      changeMap.set(index, {
        layerId,
        x: point.x,
        y: point.y,
        before: existing ? existing.before : beforePixels[index],
        after: color,
      });
    };

    moveState.sourceIndices.forEach((index) => setPixelAtIndex(index, EMPTY_PIXEL));

    moveState.sourcePixels.forEach((pixel) => {
      const x = pixel.x + offset.x;
      const y = pixel.y + offset.y;

      if (!isInsideBoard(size, x, y)) {
        return;
      }

      setPixelAtIndex(toIndex(size, x, y), pixel.color);
    });

    const changes = [...changeMap.values()].filter((change) => change.before !== change.after);

    if (changes.length === 0) {
      pushHistory([], { before: moveState.sourceIndices, after: movedSelection });
      return;
    }

    replacePixels(next);
    pushHistory(changes, { before: moveState.sourceIndices, after: movedSelection });
    publishPixelBatch(
      changes.map((change) => ({
        layerId: change.layerId,
        x: change.x,
        y: change.y,
        color: change.after,
      })),
      "selection-move",
    );
  }, [publishPixelBatch, pushHistory, replacePixels, replaceSelectionIndices]);
  const handleUndo = useCallback(() => {
    const operation = historyRef.current[historyRef.current.length - 1];

    if (!operation) {
      return;
    }

    historyRef.current = historyRef.current.slice(0, -1);
    setUndoDepth(historyRef.current.length);

    const size = canvasSizeRef.current;
    const nextLayers = layersRef.current.map((layer) => ({ ...layer, pixels: [...layer.pixels] }));
    const reverted: PixelChange[] = [];
    const redoable: HistoryChange[] = [];

    operation.changes.forEach((change) => {
      if (!isInsideBoard(size, change.x, change.y)) {
        return;
      }

      const layer = nextLayers.find((item) => item.id === change.layerId);

      if (!layer) {
        return;
      }

      const index = toIndex(size, change.x, change.y);

      if (layer.pixels[index] !== change.after) {
        return;
      }

      layer.pixels[index] = change.before;
      reverted.push({ layerId: change.layerId, x: change.x, y: change.y, color: change.before });
      redoable.push(change);
    });

    if (reverted.length === 0 && !operation.selectionBefore) {
      setRedoDepth(redoHistoryRef.current.length);
      return;
    }

    redoHistoryRef.current = [
      ...redoHistoryRef.current,
      {
        changes: redoable,
        selectionBefore: operation.selectionBefore,
        selectionAfter: operation.selectionAfter,
      },
    ].slice(-MAX_HISTORY);
    setRedoDepth(redoHistoryRef.current.length);

    if (reverted.length > 0) {
      replaceLayers(nextLayers, activeLayerIdRef.current);
    }

    if (operation.selectionBefore) {
      replaceSelectionIndices(operation.selectionBefore);
      setSelectionPreviewIndices([]);
      selectionMoveRef.current = null;
      setSelectionMoveOffset(null);
    }

    if (reverted.length > 0) {
      publishPixelBatch(reverted, "undo");
    }
  }, [publishPixelBatch, replaceLayers, replaceSelectionIndices]);

  const handleRedo = useCallback(() => {
    const operation = redoHistoryRef.current[redoHistoryRef.current.length - 1];

    if (!operation) {
      return;
    }

    redoHistoryRef.current = redoHistoryRef.current.slice(0, -1);
    setRedoDepth(redoHistoryRef.current.length);

    const size = canvasSizeRef.current;
    const nextLayers = layersRef.current.map((layer) => ({ ...layer, pixels: [...layer.pixels] }));
    const applied: PixelChange[] = [];
    const historyChanges: HistoryChange[] = [];

    operation.changes.forEach((change) => {
      if (!isInsideBoard(size, change.x, change.y)) {
        return;
      }

      const layer = nextLayers.find((item) => item.id === change.layerId);

      if (!layer) {
        return;
      }

      const index = toIndex(size, change.x, change.y);

      if (layer.pixels[index] !== change.before) {
        return;
      }

      layer.pixels[index] = change.after;
      applied.push({ layerId: change.layerId, x: change.x, y: change.y, color: change.after });
      historyChanges.push(change);
    });

    if (applied.length === 0 && !operation.selectionAfter) {
      return;
    }

    historyRef.current = [
      ...historyRef.current,
      {
        changes: historyChanges,
        selectionBefore: operation.selectionBefore,
        selectionAfter: operation.selectionAfter,
      },
    ].slice(-MAX_HISTORY);
    setUndoDepth(historyRef.current.length);

    if (applied.length > 0) {
      replaceLayers(nextLayers, activeLayerIdRef.current);
    }

    if (operation.selectionAfter) {
      replaceSelectionIndices(operation.selectionAfter);
      setSelectionPreviewIndices([]);
      selectionMoveRef.current = null;
      setSelectionMoveOffset(null);
    }

    if (applied.length > 0) {
      publishPixelBatch(applied, "redo");
    }
  }, [publishPixelBatch, replaceLayers, replaceSelectionIndices]);

  useEffect(() => {
    pixelsRef.current = pixels;
    activeLayerIdRef.current = activeLayer.id;
  }, [activeLayer.id, pixels]);

  useEffect(() => {
    layersRef.current = layers;
  }, [layers]);

  useEffect(() => {
    canvasSizeRef.current = canvasSize;
  }, [canvasSize]);

  useEffect(() => {
    paletteRef.current = palette;
  }, [palette]);

  useEffect(() => {
    userNameRef.current = userName;
  }, [userName]);

  useEffect(() => {
    roomSessionRef.current = roomSession;
    pendingPixelChangesRef.current.clear();

    if (pixelPersistTimerRef.current) {
      window.clearTimeout(pixelPersistTimerRef.current);
      pixelPersistTimerRef.current = null;
    }

    if (roomSession) {
      window.sessionStorage.setItem(
        STORAGE_ROOM_SESSION,
        JSON.stringify(roomSession),
      );
    } else {
      window.sessionStorage.removeItem(STORAGE_ROOM_SESSION);
    }
  }, [roomSession]);

  useEffect(() => {
    if (!roomSession) {
      return;
    }

    let active = true;

    const sendHeartbeat = async () => {
      try {
        const response = await fetch(
          "/api/rooms/" + encodeURIComponent(roomSession.roomId) + "/heartbeat",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              participantId: roomSession.participantId,
              sessionToken: roomSession.sessionToken,
            }),
          },
        );

        if (response.ok || !active) {
          return;
        }

        if ([401, 404, 410].includes(response.status)) {
          setConnectionState("error");
          setRoomSession(null);
          setRoomStatus("Room session expired. Join the room again.");
          return;
        }

        setRoomStatus("The room heartbeat could not be sent.");
      } catch {
        if (active) {
          setRoomStatus("The room heartbeat could not be sent.");
        }
      }
    };

    void sendHeartbeat();

    const intervalId = window.setInterval(
      () => void sendHeartbeat(),
      HEARTBEAT_INTERVAL_MS,
    );

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [roomSession]);
  useEffect(() => {
    if (!roomSession) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      void fetch(
        "/api/rooms/" +
          encodeURIComponent(roomSession.roomId) +
          "/participants/me",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: roomSession.participantId,
            sessionToken: roomSession.sessionToken,
            displayName,
            userColor,
          }),
        },
      ).then((response) => {
        if (!response.ok) {
          setRoomStatus("User settings could not be saved.");
        }
      }).catch(() => {
        setRoomStatus("User settings could not be saved.");
      });
    }, 500);

    return () => window.clearTimeout(timeoutId);
  }, [displayName, roomSession, userColor]);
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    window.localStorage.setItem(STORAGE_LAST_ROOM, activeRoomId);
    window.localStorage.setItem(STORAGE_USER_NAME, displayName);
    window.localStorage.setItem(
      ROOM_STORAGE_PREFIX + activeRoomId,
      JSON.stringify({ canvasSize, layers, activeLayerId }),
    );
    window.localStorage.setItem(STORAGE_PALETTE, JSON.stringify(palette));
  }, [activeLayerId, activeRoomId, canvasSize, displayName, layers, palette]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    window.localStorage.setItem(STORAGE_ZOOM, String(zoom));
  }, [zoom]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    window.localStorage.setItem(STORAGE_EXPORT_SCALE, String(exportScale));
  }, [exportScale]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    window.localStorage.setItem(STORAGE_BRUSH_SIZE, String(brushSize));
  }, [brushSize]);

  const finalizePolygonLasso = useCallback(() => {
    if (polygonLassoPoints.length < 2) {
      return;
    }

    applySelectionPoints(getPolygonSelectionPoints(polygonLassoPoints, canvasSizeRef.current), selectionCombineRef.current);
    setPolygonLassoPoints([]);
    setSelectionPreviewIndices([]);
  }, [applySelectionPoints, polygonLassoPoints]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const key = event.key.toLowerCase();

      if ((event.ctrlKey || event.metaKey) && ((key === "z" && event.shiftKey) || key === "y")) {
        event.preventDefault();
        handleRedo();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && key === "z" && !event.shiftKey) {
        event.preventDefault();
        handleUndo();
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey || isTextEditingTarget(target)) {
        return;
      }

      if (key === "escape") {
        event.preventDefault();

        if (polygonLassoPoints.length > 0) {
          setPolygonLassoPoints([]);
          setSelectionPreviewIndices([]);
          return;
        }

        clearSelection();
        return;
      }

      if (key === "enter" && activeTool === "select-polygon" && polygonLassoPoints.length > 0) {
        event.preventDefault();
        finalizePolygonLasso();
        return;
      }

      const shortcutTool = getShortcutTool(event);

      if (shortcutTool) {
        event.preventDefault();
        selectTool(shortcutTool);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeTool, clearSelection, finalizePolygonLasso, handleRedo, handleUndo, polygonLassoPoints.length, selectTool]);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();

    if (!supabase || !roomSession) {
      return;
    }
    const senderId = globalThis.crypto?.randomUUID?.() ?? makeRoomId();
    realtimeSenderIdRef.current = senderId;


    const channel = supabase.channel("room:" + roomSession.channelSecret, {
      config: {
        broadcast: { self: false },
        presence: { key: clientId },
      },
    });

    const syncPresence = () => {
      const state = channel.presenceState() as Record<string, PresenceValue[]>;
      const nextPeers = Object.entries(state).map(([id, values]) => {
        const latest = values[values.length - 1];
        return {
          id,
          name: latest?.name || "Guest",
          color: latest?.color || getUserColor(id),
        };
      });

      setPeers(
        nextPeers.length > 0
          ? nextPeers
          : [
              {
                id: clientId,
                name: userNameRef.current.trim() || "Guest",
                color: userColor,
              },
            ],
      );
    };

    channel
      .on("broadcast", { event: "batch" }, (message) => {
        const payload = message.payload as BatchPayload;

        if (payload.senderId === senderId || !Array.isArray(payload.changes)) {
          return;
        }

        applyRemoteChanges(payload.changes);
      })
      .on("broadcast", { event: "snapshot" }, (message) => {
        const payload = message.payload as SnapshotPayload;

        if (payload.senderId === senderId) {
          return;
        }

        const snapshotCanvasSize = safeCanvasSize(payload.canvasSize);
        const snapshotLayers = sanitizeLayers(payload.layers, snapshotCanvasSize);

        if (snapshotLayers) {
          replaceRoomState(snapshotCanvasSize, snapshotLayers, payload.activeLayerId);
          resetHistory();
          return;
        }

        const snapshotPixels = sanitizePixelArray(payload.pixels, snapshotCanvasSize);

        if (!snapshotPixels) {
          return;
        }

        replaceRoomState(snapshotCanvasSize, createDefaultLayers(snapshotCanvasSize, snapshotPixels));
        resetHistory();
      })
      .on("broadcast", { event: "layers" }, (message) => {
        const payload = message.payload as LayersPayload;

        if (payload.senderId === senderId || !Array.isArray(payload.layers)) {
          return;
        }

        applyRemoteLayers(payload);
      })
      .on("broadcast", { event: "snapshot-request" }, (message) => {
        const payload = message.payload as { clientId?: string; senderId?: string };

        if (payload.senderId === senderId) {
          return;
        }

        void channel.send({
          type: "broadcast",
          event: "snapshot",
          payload: {
            canvasSize: canvasSizeRef.current,
            layers: layersRef.current,
            activeLayerId: activeLayerIdRef.current,
            clientId,
            senderId,
            at: Date.now(),
          } satisfies SnapshotPayload,
        });
      })
      .on("broadcast", { event: "cursor" }, (message) => {
        const payload = message.payload as CursorPayload;

        if (payload.senderId === senderId) {
          return;
        }

        setRemoteCursors((current) => ({
          ...current,
          [payload.clientId]: payload,
        }));
      })
      .on("presence", { event: "sync" }, syncPresence)
      .on("presence", { event: "join" }, syncPresence)
      .on("presence", { event: "leave" }, syncPresence)
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          setConnectionState("online");

          void channel.track({
            name: userNameRef.current.trim() || "Guest",
            color: userColor,
            online_at: new Date().toISOString(),
          });

          void channel.send({
            type: "broadcast",
            event: "snapshot-request",
            payload: { clientId, senderId, at: Date.now() },
          });
        }

        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          setConnectionState("error");
        }
      });

    channelRef.current = channel;

    return () => {
      channelRef.current = null;
      if (realtimeSenderIdRef.current === senderId) {
        realtimeSenderIdRef.current = "";
      }
      void channel.untrack();
      void supabase.removeChannel(channel);
    };
  }, [applyRemoteChanges, applyRemoteLayers, clientId, replaceRoomState, resetHistory, roomSession, userColor]);

  useEffect(() => {
    if (connectionState !== "online" || !channelRef.current) {
      return;
    }

    void channelRef.current.track({
      name: displayName,
      color: userColor,
      online_at: new Date().toISOString(),
    });
  }, [connectionState, displayName, userColor]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setRemoteCursors((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([, cursor]) => now - cursor.at < 4000),
        ),
      );
    }, 2000);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!hasSelection && selectionPreviewIndices.length === 0 && !selectionMoveOffset) {
      return;
    }

    const timer = window.setInterval(() => {
      setSelectionMarchOffset((current) => (current + 1) % 16);
    }, SELECTION_MARCH_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [hasSelection, selectionMoveOffset, selectionPreviewIndices.length]);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");

    if (!canvas || !context) {
      return;
    }

    const cell = CANVAS_RENDER_SIZE / canvasSize;
    let previewColor: PixelColor = activeTool === "eraser" ? EMPTY_PIXEL : selectedColor;
    const movingState = selectionMoveRef.current;
    const displayedSelection = movingState
      ? getShiftedSelectionIndices(movingState.sourceIndices, movingState.offset, canvasSize)
      : selectionPreviewIndices.length > 0
        ? selectionPreviewIndices
        : selectionIndices;

    if (activeTool === "tone" && hoverCell && isInsideBoard(canvasSize, hoverCell.x, hoverCell.y)) {
      const hoverColor = pixels[toIndex(canvasSize, hoverCell.x, hoverCell.y)];
      previewColor = hoverColor ? transformToneColor(hoverColor, toneMode, toneStrength, toneHueShift) : EMPTY_PIXEL;
    }

    context.clearRect(0, 0, CANVAS_RENDER_SIZE, CANVAS_RENDER_SIZE);
    drawTransparencyBackground(context, canvasSize);

    [...layers].reverse().forEach((layer) => {
      if (!layer.visible) {
        return;
      }

      layer.pixels.forEach((pixel, index) => {
        if (pixel === null) {
          return;
        }

        const x = index % canvasSize;
        const y = Math.floor(index / canvasSize);
        context.fillStyle = pixel;
        context.fillRect(x * cell, y * cell, cell, cell);
      });
    });

    if (movingState) {
      drawSelectionMovePreview(context, movingState, canvasSize, cell);
    }


    const shouldShowPaintPreview = !isSelectionTool(activeTool);
    const hoverPreviewCells =
      shouldShowPaintPreview && hoverCell && previewCells.length === 0 && isInsideBoard(canvasSize, hoverCell.x, hoverCell.y)
        ? getBrushPoints(hoverCell, activeTool === "fill" || activeTool === "eyedropper" ? 1 : brushSize, canvasSize)
        : [];
    const rawCellsToPreview = previewCells.length > 0 ? previewCells : hoverPreviewCells;
    const cellsToPreview = usesSelectionMask(activeTool) ? filterPointsBySelection(rawCellsToPreview) : rawCellsToPreview;

    cellsToPreview.forEach((point) => {
      const x = point.x * cell;
      const y = point.y * cell;
      const isHoverPreview = previewCells.length === 0;
      let cellPreviewColor = previewColor;

      const existingColor = pixels[toIndex(canvasSize, point.x, point.y)];

      if (activeTool === "tone") {
        cellPreviewColor = existingColor ? transformToneColor(existingColor, toneMode, toneStrength, toneHueShift) : EMPTY_PIXEL;
      } else if (cellPreviewColor && activeTool !== "eraser") {
        cellPreviewColor = blendSourceOver(existingColor, cellPreviewColor);
      }

      context.save();

      if (cellPreviewColor) {
        drawTransparencyCellBackground(context, point, cell);
        context.fillStyle = cellPreviewColor;
        context.fillRect(x, y, cell, cell);
      } else if (activeTool === "eraser") {
        drawTransparentCellMark(context, x, y, cell, isHoverPreview);
      }

      context.restore();
    });

    Object.values(remoteCursors).forEach((cursor) => {
      if (!isInsideBoard(canvasSize, cursor.x, cursor.y)) {
        return;
      }

      const x = cursor.x * cell;
      const y = cursor.y * cell;
      context.save();
      context.fillStyle = hexToRgba(cursor.color, 0.18);
      context.strokeStyle = hexToRgba(cursor.color, 0.78);
      context.lineWidth = Math.max(2, Math.min(4, cell * 0.28));
      context.fillRect(x, y, cell, cell);
      context.strokeRect(x + 1, y + 1, Math.max(1, cell - 2), Math.max(1, cell - 2));
      context.restore();
    });

    drawSelectionMarchingAnts(context, displayedSelection, canvasSize, cell, selectionMarchOffset);
  }, [
    activeTool,
    brushSize,
    canvasSize,
    filterPointsBySelection,
    hoverCell,
    layers,
    pixels,
    previewCells,
    remoteCursors,
    selectedColor,
    selectionIndices,
    selectionMarchOffset,
    selectionMoveOffset,
    selectionPreviewIndices,
    toneHueShift,
    toneMode,
    toneStrength,
  ]);

  const getCanvasCell = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;

    if (!canvas) {
      return null;
    }

    const rect = canvas.getBoundingClientRect();
    const size = canvasSizeRef.current;
    const x = Math.floor(((event.clientX - rect.left) / rect.width) * size);
    const y = Math.floor(((event.clientY - rect.top) / rect.height) * size);

    if (!isInsideBoard(size, x, y)) {
      return null;
    }

    return { x, y };
  }, []);

  const sendCursor = useCallback(
    (x: number, y: number) => {
      const now = Date.now();

      if (now - lastCursorSentRef.current < 80) {
        return;
      }

      lastCursorSentRef.current = now;
      sendRealtime("cursor", {
        x,
        y,
        clientId,
        senderId: realtimeSenderIdRef.current,
        userName: displayName,
        color: userColor,
        at: now,
      } satisfies CursorPayload);
    },
    [clientId, displayName, sendRealtime, userColor],
  );

  const handleCanvasWheel = useCallback((event: WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();

    if (event.ctrlKey || event.metaKey) {
      const direction = event.deltaY < 0 ? 1 : -1;
      setBrushSize((current) => clampBrushSize(current + direction));
      return;
    }

    const viewport = canvasViewportRef.current;
    const canvas = canvasRef.current;

    if (!viewport || !canvas) {
      return;
    }

    const canvasRect = canvas.getBoundingClientRect();
    const ratioX = canvasRect.width > 0 ? (event.clientX - canvasRect.left) / canvasRect.width : 0.5;
    const ratioY = canvasRect.height > 0 ? (event.clientY - canvasRect.top) / canvasRect.height : 0.5;
    const focus = {
      clientX: event.clientX,
      clientY: event.clientY,
      ratioX: Math.min(1, Math.max(0, ratioX)),
      ratioY: Math.min(1, Math.max(0, ratioY)),
    };

    setZoom((current) => {
      const next = zoomFromWheel(current, event.deltaY);

      if (next === current) {
        return current;
      }

      pendingZoomFocusRef.current = focus;
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    const focus = pendingZoomFocusRef.current;
    const viewport = canvasViewportRef.current;
    const canvas = canvasRef.current;

    if (!focus || !viewport || !canvas) {
      return;
    }

    pendingZoomFocusRef.current = null;

    const canvasRect = canvas.getBoundingClientRect();
    const focusedClientX = canvasRect.left + canvasRect.width * focus.ratioX;
    const focusedClientY = canvasRect.top + canvasRect.height * focus.ratioY;

    viewport.scrollLeft += focusedClientX - focus.clientX;
    viewport.scrollTop += focusedClientY - focus.clientY;
  }, [zoom]);

  useEffect(() => {
    const viewport = canvasViewportRef.current;

    if (!viewport) {
      return;
    }

    viewport.addEventListener("wheel", handleCanvasWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", handleCanvasWheel);
  }, [handleCanvasWheel]);

  const beginCanvasPan = useCallback((clientX: number, clientY: number, pointerId?: number) => {
    const viewport = canvasViewportRef.current;

    if (!viewport) {
      return false;
    }

    panStateRef.current = {
      pointerId,
      clientX,
      clientY,
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop,
    };
    setIsPanning(true);
    return true;
  }, []);

  const moveCanvasPan = useCallback((clientX: number, clientY: number) => {
    const panState = panStateRef.current;
    const viewport = canvasViewportRef.current;

    if (!panState || !viewport) {
      return false;
    }

    viewport.scrollLeft = panState.scrollLeft - (clientX - panState.clientX);
    viewport.scrollTop = panState.scrollTop - (clientY - panState.clientY);
    return true;
  }, []);

  const finishCanvasPan = useCallback((target?: HTMLCanvasElement, pointerId?: number) => {
    if (pointerId !== undefined && target?.hasPointerCapture(pointerId)) {
      target.releasePointerCapture(pointerId);
    }

    panStateRef.current = null;
    setIsPanning(false);
  }, []);

  useEffect(() => {
    const viewport = canvasViewportRef.current;

    if (!viewport) {
      return;
    }

    const handleMouseDown = (event: MouseEvent) => {
      if (event.button !== 1) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      beginCanvasPan(event.clientX, event.clientY);
    };

    const handleMouseMove = (event: MouseEvent) => {
      const panState = panStateRef.current;

      if (!panState || panState.pointerId !== undefined) {
        return;
      }

      event.preventDefault();
      moveCanvasPan(event.clientX, event.clientY);
    };

    const handleMouseUp = (event: MouseEvent) => {
      const panState = panStateRef.current;

      if (event.button !== 1 || !panState || panState.pointerId !== undefined) {
        return;
      }

      event.preventDefault();
      finishCanvasPan();
    };

    const handleAuxClick = (event: MouseEvent) => {
      if (event.button === 1) {
        event.preventDefault();
      }
    };

    viewport.addEventListener("mousedown", handleMouseDown);
    viewport.addEventListener("auxclick", handleAuxClick);
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      viewport.removeEventListener("mousedown", handleMouseDown);
      viewport.removeEventListener("auxclick", handleAuxClick);
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [beginCanvasPan, finishCanvasPan, moveCanvasPan]);

  const handleSelectionPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>, cell: Point) => {
    const combineMode = getSelectionCombineMode(event.button, event.shiftKey);
    selectionCombineRef.current = combineMode;

    if (event.button === 0 && !event.shiftKey && hasSelection && isCellSelected(cell)) {
      isPointerDownRef.current = beginSelectionMove(cell);
      dragStartRef.current = cell;
      dragEndRef.current = cell;
      return;
    }

    if (activeTool === "magic-wand") {
      const points = getMagicWandSelectionPoints(pixelsRef.current, cell, canvasSizeRef.current, wandThreshold, wandMode);
      applySelectionPoints(points, combineMode);
      return;
    }

    if (activeTool === "select-polygon") {
      setPolygonLassoPoints((current) => [...current, cell]);
      setSelectionPreviewIndices([]);
      return;
    }

    isPointerDownRef.current = true;
    dragStartRef.current = cell;
    dragEndRef.current = cell;

    if (activeTool === "select-lasso") {
      lassoPathRef.current = [cell];
      setSelectionPreviewFromPoints([cell]);
      return;
    }

    setSelectionPreviewFromPoints(getSelectionShapePoints(activeTool as SelectionToolMode, cell, cell, canvasSizeRef.current));
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.preventDefault();

    if (event.button === 1) {
      event.currentTarget.setPointerCapture(event.pointerId);
      beginCanvasPan(event.clientX, event.clientY, event.pointerId);
      return;
    }

    if (event.button !== 0 && !(event.button === 2 && isSelectionTool(activeTool))) {
      return;
    }

    event.currentTarget.setPointerCapture(event.pointerId);

    const cell = getCanvasCell(event);

    if (!cell) {
      setHoverCell(null);
      return;
    }

    setHoverCell(cell);
    sendCursor(cell.x, cell.y);

    if (isSelectionTool(activeTool)) {
      handleSelectionPointerDown(event, cell);
      return;
    }

    if (event.button !== 0) {
      return;
    }

    if (activeTool === "eyedropper") {
      pickColorFrom(cell);
      return;
    }

    if (activeTool === "fill") {
      fillFrom(cell);
      return;
    }

    isPointerDownRef.current = true;
    dragStartRef.current = cell;
    dragEndRef.current = cell;

    if (activeTool === "pencil" || activeTool === "eraser" || activeTool === "tone") {
      strokeChangesRef.current.clear();
      strokeBasePixelsRef.current = [...pixelsRef.current];
      lastPaintedPointRef.current = cell;
      paintPencilTo(cell);
      return;
    }

    setPreviewCells(getShapePoints(activeTool, cell, cell, canvasSizeRef.current, brushSize, isShapeFilled));
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const panState = panStateRef.current;

    if (panState?.pointerId === event.pointerId) {
      event.preventDefault();
      moveCanvasPan(event.clientX, event.clientY);
      return;
    }

    const cell = getCanvasCell(event);

    if (!cell) {
      setHoverCell(null);
      return;
    }

    setHoverCell(cell);
    sendCursor(cell.x, cell.y);

    if (activeTool === "select-polygon" && polygonLassoPoints.length > 0 && !selectionMoveRef.current) {
      setSelectionPreviewFromPoints(getPolygonSelectionPoints([...polygonLassoPoints, cell], canvasSizeRef.current));
    }

    if (!isPointerDownRef.current) {
      return;
    }

    dragEndRef.current = cell;

    if (selectionMoveRef.current) {
      updateSelectionMove(cell);
      return;
    }

    if (isSelectionTool(activeTool)) {
      const start = dragStartRef.current;

      if (!start) {
        return;
      }

      if (activeTool === "select-lasso") {
        const path = lassoPathRef.current;
        const lastPoint = path[path.length - 1] ?? start;

        if (lastPoint.x !== cell.x || lastPoint.y !== cell.y) {
          lassoPathRef.current = uniquePoints([...path, ...getLinePoints(lastPoint, cell, canvasSizeRef.current)], canvasSizeRef.current);
          const nextPath = lassoPathRef.current;
          setSelectionPreviewFromPoints(
            nextPath.length >= 3 ? getPolygonSelectionPoints(nextPath, canvasSizeRef.current) : nextPath,
          );
        }

        return;
      }

      if (activeTool === "select-rect" || activeTool === "select-ellipse") {
        setSelectionPreviewFromPoints(getSelectionShapePoints(activeTool, start, cell, canvasSizeRef.current));
      }

      return;
    }

    if (activeTool === "pencil" || activeTool === "eraser" || activeTool === "tone") {
      paintPencilTo(cell);
      return;
    }

    const start = dragStartRef.current;

    if (!start) {
      return;
    }

    setPreviewCells(getShapePoints(activeTool, start, cell, canvasSizeRef.current, brushSize, isShapeFilled));
  };

  const resetPointerState = () => {
    isPointerDownRef.current = false;
    dragStartRef.current = null;
    dragEndRef.current = null;
    lastPaintedPointRef.current = null;
    strokeBasePixelsRef.current = null;
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (panStateRef.current?.pointerId === event.pointerId) {
      event.preventDefault();
      finishCanvasPan(event.currentTarget, event.pointerId);
      return;
    }

    const start = dragStartRef.current;
    const end = getCanvasCell(event) ?? dragEndRef.current ?? start;

    if (selectionMoveRef.current) {
      finishSelectionMove();
    } else if (isSelectionTool(activeTool)) {
      if (start && end && activeTool === "select-lasso") {
        const path = lassoPathRef.current.length > 0 ? lassoPathRef.current : [start, end];
        applySelectionPoints(getPolygonSelectionPoints(path, canvasSizeRef.current), selectionCombineRef.current);
        lassoPathRef.current = [];
      } else if (start && end && (activeTool === "select-rect" || activeTool === "select-ellipse")) {
        applySelectionPoints(getSelectionShapePoints(activeTool, start, end, canvasSizeRef.current), selectionCombineRef.current);
      }
    } else if (activeTool === "pencil" || activeTool === "eraser" || activeTool === "tone") {
      finishPencilStroke();
    } else if (start && end && activeTool !== "fill" && activeTool !== "eyedropper") {
      const points = getShapePoints(activeTool, start, end, canvasSizeRef.current, brushSize, isShapeFilled);
      commitCells(points, selectedColor, { operation: activeTool, blend: true });
    }

    resetPointerState();
    setHoverCell(end ?? null);
    setPreviewCells([]);
    setSelectionPreviewIndices([]);

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    resetPointerState();
    panStateRef.current = null;
    selectionMoveRef.current = null;
    lassoPathRef.current = [];
    setSelectionMoveOffset(null);
    setIsPanning(false);
    strokeChangesRef.current.clear();
    strokeBasePixelsRef.current = null;
    setHoverCell(null);
    setPreviewCells([]);
    setSelectionPreviewIndices([]);

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handlePointerLeave = () => {
    if (panStateRef.current) {
      return;
    }

    if (!isPointerDownRef.current) {
      setHoverCell(null);
    }
  };

  const handleCanvasDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (activeTool !== "select-polygon" || polygonLassoPoints.length === 0) {
      return;
    }

    event.preventDefault();
    finalizePolygonLasso();
  };

  const activateRoomResult = (result: RoomApiResult, statusMessage: string) => {
    const roomState = parseRoomApiSnapshot(result.room.snapshot);

    if (!roomState) {
      throw new Error("The room snapshot could not be read.");
    }

    const session: RoomSession = {
      roomId: result.room.id,
      channelSecret: result.room.channelSecret,
      accessMode: result.room.accessMode,
      roomPassword: result.room.password,
      sessionToken: result.participant.sessionToken,
      participantId: result.participant.id,
    };

    setRoomSession(session);
    setRoomInput(result.room.id);
    setActiveRoomId(result.room.id);
    setRoomAccessMode(result.room.accessMode);
    setRoomPassword(result.room.password ?? "");
    setNewRoomCanvasSize(roomState.canvasSize);
    setUserName(result.participant.displayName);
    replaceRoomState(
      roomState.canvasSize,
      roomState.layers,
      roomState.activeLayerId,
    );
    resetHistory();
    setRemoteCursors({});
    setHoverCell(null);
    setPreviewCells([]);
    setFileStatus("");
    setRoomStatus(statusMessage);
    setConnectionState(supabaseReady ? "connecting" : "offline");
  };

  const createServerRoom = async (project?: StoredRoomState) => {
    setIsRoomBusy(true);
    setRoomStatus("");

    try {
      const result = await requestRoomApi("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          participantId: clientId,
          displayName,
          userColor,
          canvasSize: project?.canvasSize ?? newRoomCanvasSize,
          accessMode: roomAccessMode,
          password: roomAccessMode === "password" ? roomPassword : undefined,
          layers: project?.layers.map((layer) => ({
            id: layer.id,
            name: layer.name,
            visible: layer.visible,
            pixels: serializePixels(layer.pixels),
          })),
        }),
      });

      activateRoomResult(result, "Room created.");
      return true;
    } catch (error) {
      setRoomStatus(
        error instanceof Error ? error.message : "The room could not be created.",
      );
      return false;
    } finally {
      setIsRoomBusy(false);
    }
  };

  const handleJoinRoom = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextRoom = roomInput.trim().toLowerCase();

    setIsRoomBusy(true);
    setRoomStatus("");

    try {
      const result = await requestRoomApi(
        "/api/rooms/" + encodeURIComponent(nextRoom) + "/join",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            participantId: clientId,
            displayName,
            userColor,
            password: roomPassword,
          }),
        },
      );

      activateRoomResult(result, "Joined room.");
    } catch (error) {
      setRoomStatus(
        error instanceof Error ? error.message : "The room could not be joined.",
      );
    } finally {
      setIsRoomBusy(false);
    }
  };

  const handleCreateRoom = () => {
    void createServerRoom();
  };

  const handleSelectedColorAlphaChange = (alpha: number) => {
    if (!selectedColor) {
      return;
    }

    const currentColor = selectedColor;
    const nextColor = withColorAlpha(currentColor, alpha);
    setSelectedColor(nextColor);
    setNewPaletteColor(nextColor);
    setPalette((currentPalette) => {
      const index = currentPalette.indexOf(currentColor);

      if (index === -1) {
        return currentPalette;
      }

      const nextPalette = [...currentPalette];
      nextPalette[index] = nextColor;
      const sanitized = sanitizePalette(nextPalette);
      paletteRef.current = sanitized;
      return sanitized;
    });
  };

  const handleEditablePaletteAlphaChange = (alpha: number) => {
    const currentDraft = normalizeHexColor(newPaletteColor);

    if (currentDraft && selectedColor === currentDraft) {
      handleSelectedColorAlphaChange(alpha);
      return;
    }

    setNewPaletteColor(withColorAlpha(editablePaletteColor, alpha));
  };

  const handleAddPaletteColor = () => {
    const color = normalizeHexColor(newPaletteColor);

    if (!color) {
      return;
    }

    const existing = paletteRef.current.filter((item) => item !== color);
    const nextPalette = [...existing, color].slice(-MAX_PALETTE_COLORS);
    setSelectedColor(color);
    setNewPaletteColor(color);
    setIsPaletteDeleteMode(false);
    replacePalette(nextPalette);
  };

  const handleDeletePaletteColor = (color: string) => {
    if (paletteRef.current.length <= 1) {
      return;
    }

    const nextPalette = paletteRef.current.filter((item) => item !== color);

    if (nextPalette.length === 0) {
      return;
    }

    if (selectedColor === color) {
      setNewPaletteColor(nextPalette[0]);
    }

    replacePalette(nextPalette);
  };


  const handleAddLayer = () => {
    const size = canvasSizeRef.current;
    const nextLayer = createPixelLayer(size, "Layer " + (layersRef.current.length + 1));
    const nextLayers = [nextLayer, ...layersRef.current];

    replaceLayers(nextLayers, nextLayer.id);
    broadcastLayers(nextLayers, "add-layer");
    persistLayers(nextLayers);
  };

  const handleToggleLayerVisibility = (layerId: string) => {
    const nextLayers = layersRef.current.map((layer) =>
      layer.id === layerId ? { ...layer, visible: !layer.visible } : layer,
    );

    replaceLayers(nextLayers, activeLayerIdRef.current);
    broadcastLayers(nextLayers, "toggle-layer");
    persistLayers(nextLayers);
  };

  const handleMoveLayer = (layerId: string, direction: -1 | 1) => {
    const current = layersRef.current;
    const index = current.findIndex((layer) => layer.id === layerId);
    const nextIndex = index + direction;

    if (index === -1 || nextIndex < 0 || nextIndex >= current.length) {
      return;
    }

    const nextLayers = [...current];
    const [layer] = nextLayers.splice(index, 1);
    nextLayers.splice(nextIndex, 0, layer);
    replaceLayers(nextLayers, activeLayerIdRef.current);
    broadcastLayers(nextLayers, "move-layer");
    persistLayers(nextLayers);
  };

  const handleDeleteLayer = (layerId: string) => {
    const current = layersRef.current;
    const index = current.findIndex((layer) => layer.id === layerId);

    if (current.length <= 1 || index === -1) {
      return;
    }

    const deletingActiveLayer = activeLayerIdRef.current === layerId;
    const nextLayers = current.filter((layer) => layer.id !== layerId);
    const nextActiveLayerId = deletingActiveLayer
      ? nextLayers[Math.min(index, nextLayers.length - 1)].id
      : activeLayerIdRef.current;

    replaceLayers(nextLayers, nextActiveLayerId);

    if (deletingActiveLayer) {
      clearSelection();
    }

    resetHistory();
    broadcastLayers(nextLayers, "delete-layer");
    persistLayers(nextLayers);
  };
  const handleExport = () => {
    const size = canvasSizeRef.current;
    const scale = exportScale;
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = size * scale;
    exportCanvas.height = size * scale;
    const context = exportCanvas.getContext("2d");

    if (!context) {
      return;
    }

    context.imageSmoothingEnabled = false;
    compositeLayers(layersRef.current, size).forEach((pixel, index) => {
      if (pixel === null) {
        return;
      }

      const x = index % size;
      const y = Math.floor(index / size);
      context.fillStyle = pixel;
      context.fillRect(x * scale, y * scale, scale, scale);
    });

    const link = document.createElement("a");
    link.download = activeRoomId + "-" + scale + "x.png";
    link.href = exportCanvas.toDataURL("image/png");
    link.click();
  };

  const handleExportProject = () => {
    const project = createProjectFile(canvasSizeRef.current, layersRef.current, activeLayerIdRef.current);
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: "application/json" });
    downloadBlob(activeRoomId + ".pixelroom", blob);
    setFileStatus("作品ファイルを書き出しました");
  };

  const handleImportProject = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];

    if (!file) {
      return;
    }

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const project = parseProjectFile(parsed);

      if (!project) {
        setFileStatus("作品ファイルを読み込めませんでした");
        return;
      }

      const created = await createServerRoom(project);

      if (created) {
        setFileStatus("A new room was created from the project file.");
      }
    } catch {
      setFileStatus("作品ファイルを読み込めませんでした");
    } finally {
      input.value = "";
    }
  };

  const handleCopyInvite = async () => {
    if (!inviteUrl) {
      return;
    }

    await navigator.clipboard.writeText(inviteUrl);
    setCopyLabel("コピー済み");
    window.setTimeout(() => setCopyLabel("コピー"), 1400);
  };

  return (
    <main className="min-h-screen px-4 py-4 text-[#1c1f23] sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-7xl flex-col gap-4">
        <header className="flex flex-col justify-between gap-3 border-b border-[#cfd7df] pb-4 lg:flex-row lg:items-end">
          <div>
            <p className="text-xs font-semibold uppercase text-[#0f8b8d]">Pixel Room</p>
            <h1 className="mt-1 text-3xl font-black leading-tight sm:text-4xl">
              共同ピクセルスタジオ
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="inline-flex items-center gap-2 rounded-md border border-[#cfd7df] bg-white px-3 py-2 font-semibold">
              <span
                className={
                  "h-2.5 w-2.5 rounded-full " +
                  (connectionState === "online"
                    ? "bg-[#0f8b8d]"
                    : connectionState === "connecting"
                      ? "bg-[#ffb000]"
                      : connectionState === "error"
                        ? "bg-[#e84855]"
                        : "bg-[#68717c]")
                }
              />
              {connectionText}
            </span>
            <span className="rounded-md border border-[#cfd7df] bg-white px-3 py-2 font-semibold">
              {activeRoomId}
            </span>
          </div>
        </header>

        <section className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)_240px]">
          <aside className="relative flex min-h-[320px] flex-col gap-4 border border-[#cfd7df] bg-white p-4 pb-12">
            <form className="flex flex-col gap-3" onSubmit={handleJoinRoom}>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                名前
                <input
                  className="h-11 rounded-md border border-[#cfd7df] px-3 text-base outline-none"
                  value={userName}
                  maxLength={24}
                  onChange={(event) => setUserName(event.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                部屋キー
                <input
                  className="h-11 rounded-md border border-[#cfd7df] px-3 font-mono text-sm outline-none"
                  value={roomInput}
                  maxLength={48}
                  onChange={(event) => setRoomInput(event.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                Room Access
                <select
                  className="h-11 rounded-md border border-[#cfd7df] bg-white px-3 text-base outline-none"
                  disabled={isRoomBusy}
                  value={roomAccessMode}
                  onChange={(event) => setRoomAccessMode(event.target.value as RoomAccessMode)}
                >
                  <option value="link">Link Only</option>
                  <option value="password">Password</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                Room Password
                <input
                  className="h-11 rounded-md border border-[#cfd7df] px-3 text-base outline-none"
                  disabled={isRoomBusy}
                  maxLength={128}
                  placeholder={roomAccessMode === "password" ? "Required when creating" : "Enter if the room requires it"}
                  type="password"
                  value={roomPassword}
                  onChange={(event) => setRoomPassword(event.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                Canvas Size
                <select
                  className="h-11 rounded-md border border-[#cfd7df] bg-white px-3 text-base outline-none"
                  value={newRoomCanvasSize}
                  onChange={(event) => setNewRoomCanvasSize(safeCanvasSize(event.target.value))}
                >
                  {CANVAS_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size} x {size}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  className="h-11 rounded-md bg-[#1c1f23] px-3 font-bold text-white transition hover:bg-[#30363d]"
                  disabled={isRoomBusy}
                  type="submit"
                >
                  {isRoomBusy ? "Working..." : "Join"}
                </button>
                <button
                  className="h-11 rounded-md border border-[#1c1f23] bg-white px-3 font-bold transition hover:bg-[#eef2f6]"
                  disabled={isRoomBusy}
                  type="button"
                  onClick={handleCreateRoom}
                >
                  {isRoomBusy ? "Working..." : "Create"}
                </button>
              </div>
              {roomSession?.accessMode === "password" && roomSession.roomPassword ? (
                <div className="border border-[#cfd7df] bg-[#eef2f6] px-3 py-2 text-xs">
                  <span className="font-bold">Room Password: </span>
                  <span className="font-mono">{roomSession.roomPassword}</span>
                </div>
              ) : null}
              {roomStatus ? (
                <p className="text-xs font-semibold text-[#68717c]" role="status">
                  {roomStatus}
                </p>
              ) : null}
            </form>

            <div className="flex flex-col gap-2 border-t border-[#d8dee5] pt-4">
              <div className="flex w-full max-w-[268px] items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-black">パレット</h2>
                  <span className="font-mono text-xs text-[#68717c]">{selectedColorLabel}</span>
                </div>
                <button
                  aria-pressed={isPaletteDeleteMode}
                  className={
                    "h-8 rounded-md border px-2 text-xs font-bold transition " +
                    (isPaletteDeleteMode
                      ? "border-[#e84855] bg-[#fff1f2] text-[#b4232e]"
                      : "border-[#cfd7df] bg-white text-[#1c1f23] hover:bg-[#eef2f6]")
                  }
                  type="button"
                  onClick={() => setIsPaletteDeleteMode((current) => !current)}
                >
                  Delete Colors
                </button>
              </div>
              <div className="grid w-full max-w-[268px] grid-cols-9 gap-px border border-[#1c1f23] bg-[#1c1f23] p-px">
                {palette.map((color) => {
                  const isSelected = selectedColor === color;

                  return (
                    <button
                      aria-label={isPaletteDeleteMode ? "色 " + color + " を削除" : "色 " + color}
                      className={
                        "relative aspect-square w-full border-0 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f8b8d] " +
                        (isPaletteDeleteMode
                          ? "cursor-pointer hover:opacity-70 disabled:cursor-not-allowed disabled:opacity-40"
                          : isSelected
                            ? "z-10"
                            : "hover:brightness-110")
                      }
                      disabled={isPaletteDeleteMode && palette.length <= 1}
                      key={color}
                      style={{
                        ...getSwatchBackground(color),
                        boxShadow: isPaletteDeleteMode
                          ? "inset 0 0 0 2px rgba(232, 72, 85, 0.82)"
                          : isSelected
                            ? "0 0 0 1px rgba(28, 31, 35, 0.85), inset 0 0 0 3px #ffffff, inset 0 0 0 4px rgba(28, 31, 35, 0.62)"
                            : "none",
                      }}
                      title={isPaletteDeleteMode ? color + " を削除" : color}
                      type="button"
                      onClick={() => {
                        if (isPaletteDeleteMode) {
                          handleDeletePaletteColor(color);
                          return;
                        }

                        setSelectedColor(color);
                        setNewPaletteColor(color);
                      }}
                    />
                  );
                })}
              </div>
              <div className="grid grid-cols-[44px_minmax(0,1fr)_44px] gap-2 pt-1">
                <input
                  aria-label="追加する色"
                  className="h-11 w-11 rounded-md border border-[#cfd7df] bg-white p-1"
                  type="color"
                  value={getColorBase(editablePaletteColor)}
                  onChange={(event) => setNewPaletteColor(withColorAlpha(event.target.value, editablePaletteAlpha))}
                />
                <input
                  className="h-11 rounded-md border border-[#cfd7df] px-3 font-mono text-sm outline-none"
                  maxLength={9}
                  value={newPaletteColor}
                  onChange={(event) => setNewPaletteColor(event.target.value)}
                />
                <button
                  aria-label="色を追加"
                  className="h-11 rounded-md bg-[#0f8b8d] text-xl font-black text-white transition hover:bg-[#0b7375]"
                  type="button"
                  onClick={handleAddPaletteColor}
                >
                  +
                </button>
              </div>
              <label className="flex items-center gap-2 rounded-md bg-[#eef2f6] px-3 py-2 text-sm font-bold">
                追加色 不透明度
                <input
                  aria-label="追加色の不透明度"
                  className="w-full accent-[#0f8b8d]"
                  max={100}
                  min={0}
                  type="range"
                  value={editablePaletteAlpha}
                  onChange={(event) => handleEditablePaletteAlphaChange(Number(event.target.value))}
                />
                <span className="w-10 text-right font-mono text-xs">{editablePaletteAlpha}%</span>
              </label>
            </div>

            <div className="flex flex-col gap-3 border-t border-[#d8dee5] pt-4">
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
                <label className="flex h-11 items-center justify-between gap-2 rounded-md border border-[#cfd7df] bg-white px-3 text-sm font-bold">
                  <span className="shrink-0">PNG倍率</span>
                  <select
                    aria-label="PNG倍率"
                    className="min-w-0 bg-transparent font-mono text-sm outline-none"
                    value={exportScale}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      setExportScale(EXPORT_SCALES.includes(next as (typeof EXPORT_SCALES)[number]) ? next : 16);
                    }}
                  >
                    {EXPORT_SCALES.map((scale) => (
                      <option key={scale} value={scale}>
                        {scale}x
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="h-11 rounded-md bg-[#1c1f23] px-3 text-sm font-black text-white transition hover:bg-[#30363d]"
                  type="button"
                  onClick={handleExport}
                >
                  Save PNG
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  className="h-10 rounded-md border border-[#cfd7df] bg-white px-3 text-sm font-bold transition hover:bg-[#eef2f6]"
                  type="button"
                  onClick={handleExportProject}
                >
                  作品保存
                </button>
                <button
                  className="h-10 rounded-md border border-[#cfd7df] bg-white px-3 text-sm font-bold transition hover:bg-[#eef2f6]"
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                >
                  作品読込
                </button>
              </div>
              <input
                ref={fileInputRef}
                className="hidden"
                type="file"
                accept=".pixelroom,application/json"
                onChange={(event) => void handleImportProject(event)}
              />
              {fileStatus ? <p className="text-xs font-semibold text-[#68717c]">{fileStatus}</p> : null}
            </div>
          </aside>

          <section className="flex min-w-0 flex-col gap-3 border border-[#cfd7df] bg-white p-3">
            <div className="flex h-[104px] flex-wrap items-start gap-2 overflow-y-auto border-b border-[#d8dee5] pb-2 text-sm">
              <label className="flex items-center gap-2 rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                ブラシ
                <input
                  aria-label="ブラシの太さ"
                  className="w-28 accent-[#0f8b8d]"
                  max={BRUSH_SIZE_MAX}
                  min={BRUSH_SIZE_MIN}
                  type="range"
                  value={brushSize}
                  onChange={(event) => setBrushSize(clampBrushSize(Number(event.target.value)))}
                />
                <span className="w-11 text-right font-mono text-xs">{brushSize}px</span>
              </label>

              {selectedColor ? (
                <label className="flex items-center gap-2 rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                  不透明度
                  <input
                    aria-label="選択色の不透明度"
                    className="w-24 accent-[#0f8b8d]"
                    max={100}
                    min={0}
                    type="range"
                    value={selectedColorAlpha}
                    onChange={(event) => handleSelectedColorAlphaChange(Number(event.target.value))}
                  />
                  <span className="w-10 text-right font-mono text-xs">{selectedColorAlpha}%</span>
                </label>
              ) : null}

              {isShapeTool(activeTool) ? (
                <div className="inline-flex rounded-md border border-[#cfd7df] bg-white p-1">
                  {([false, true] as const).map((filled) => (
                    <button
                      aria-pressed={isShapeFilled === filled}
                      className={
                        "h-8 rounded px-3 text-xs font-black transition " +
                        (isShapeFilled === filled ? "bg-[#1c1f23] text-white" : "text-[#68717c] hover:bg-[#eef2f6]")
                      }
                      key={filled ? "filled" : "outline"}
                      type="button"
                      onClick={() => setIsShapeFilled(filled)}
                    >
                      {filled ? "塗り" : "枠"}
                    </button>
                  ))}
                </div>
              ) : null}

              {isSelectionTool(activeTool) ? (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-2 rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                    選択
                    <span className="font-mono text-xs">{selectionCount}</span>
                  </div>
                  <button
                    className="h-9 rounded-md border border-[#cfd7df] bg-white px-3 text-xs font-black transition hover:bg-[#eef2f6] disabled:cursor-not-allowed disabled:opacity-40"
                    disabled={!hasSelection && polygonLassoPoints.length === 0}
                    type="button"
                    onClick={clearSelection}
                  >
                    解除
                  </button>
                </div>
              ) : null}

              {activeTool === "magic-wand" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                    しきい値
                    <input
                      aria-label="マジックウォンドのしきい値"
                      className="w-24 accent-[#0f8b8d]"
                      max={WAND_THRESHOLD_MAX}
                      min={WAND_THRESHOLD_MIN}
                      type="range"
                      value={wandThreshold}
                      onChange={(event) =>
                        setWandThreshold(clampNumber(Number(event.target.value), WAND_THRESHOLD_MIN, WAND_THRESHOLD_MAX))
                      }
                    />
                    <span className="w-8 text-right font-mono text-xs">{wandThreshold}</span>
                  </label>
                  <div className="inline-flex rounded-md border border-[#cfd7df] bg-white p-1">
                    {(["all", "contiguous"] as const).map((mode) => (
                      <button
                        aria-pressed={wandMode === mode}
                        className={
                          "h-8 rounded px-3 text-xs font-black transition " +
                          (wandMode === mode ? "bg-[#1c1f23] text-white" : "text-[#68717c] hover:bg-[#eef2f6]")
                        }
                        key={mode}
                        type="button"
                        onClick={() => setWandMode(mode)}
                      >
                        {mode === "all" ? "全体" : "連結"}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {activeTool === "tone" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-md border border-[#cfd7df] bg-white p-1">
                    {(["shadow", "light"] as const).map((mode) => (
                      <button
                        className={
                          "h-8 rounded px-3 text-xs font-black transition " +
                          (toneMode === mode
                            ? mode === "shadow"
                              ? "bg-[#29365f] text-white"
                              : "bg-[#d75a2b] text-white"
                            : "text-[#68717c] hover:bg-[#eef2f6]")
                        }
                        key={mode}
                        type="button"
                        onClick={() => setToneMode(mode)}
                      >
                        {mode === "shadow" ? "影" : "光"}
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                    強さ
                    <input
                      aria-label="影と光の強さ"
                      className="w-24 accent-[#0f8b8d]"
                      max={TONE_STRENGTH_MAX}
                      min={TONE_STRENGTH_MIN}
                      type="range"
                      value={toneStrength}
                      onChange={(event) =>
                        setToneStrength(clampNumber(Number(event.target.value), TONE_STRENGTH_MIN, TONE_STRENGTH_MAX))
                      }
                    />
                    <span className="w-9 text-right font-mono text-xs">{toneStrength}%</span>
                  </label>
                  <label className="flex items-center gap-2 rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                    色味
                    <input
                      aria-label="影と光の色味"
                      className="w-24 accent-[#0f8b8d]"
                      max={TONE_HUE_SHIFT_MAX}
                      min={TONE_HUE_SHIFT_MIN}
                      type="range"
                      value={toneHueShift}
                      onChange={(event) =>
                        setToneHueShift(clampNumber(Number(event.target.value), TONE_HUE_SHIFT_MIN, TONE_HUE_SHIFT_MAX))
                      }
                    />
                    <span className="w-9 text-right font-mono text-xs">{toneHueShift}%</span>
                  </label>
                  <div className="flex items-center gap-2 rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                    <span>{toneModeLabel}</span>
                    <span className="h-5 w-5 rounded border border-[#cfd7df]" style={getSwatchBackground(toneBaseColor)} />
                    <span className="text-[#68717c]">→</span>
                    <span className="h-5 w-5 rounded border border-[#cfd7df]" style={getSwatchBackground(tonePreviewColor)} />
                  </div>
                </div>
              ) : null}

              <div className="flex min-w-0 flex-1 justify-end gap-2">
                <input
                  aria-label="招待リンク"
                  className="hidden min-w-0 max-w-md flex-1 rounded-md border border-[#cfd7df] px-3 py-2 font-mono text-xs text-[#68717c] outline-none md:block"
                  readOnly
                  suppressHydrationWarning
                  value={inviteUrl}
                />
                <button
                  className="h-10 rounded-md bg-[#0f8b8d] px-4 font-bold text-white transition hover:bg-[#0b7375]"
                  type="button"
                  onClick={handleCopyInvite}
                >
                  {copyLabel}
                </button>
              </div>
            </div>

            <div
              ref={canvasViewportRef}
              className="relative flex h-[72vh] min-h-[320px] max-h-[760px] min-w-0 overflow-auto overscroll-contain bg-[#eef2f6] p-2 sm:p-4"
            >
              <div className="m-auto min-w-max">
                <canvas
                  aria-label="ピクセルキャンバス"
                  className={
                    "pixel-canvas select-none border border-[#1c1f23] bg-white " +
                    (isPanning ? "cursor-grabbing" : "cursor-crosshair")
                  }
                  height={CANVAS_RENDER_SIZE}
                  ref={canvasRef}
                  style={{ width: displayCanvasSize, height: displayCanvasSize }}
                  tabIndex={0}
                  width={CANVAS_RENDER_SIZE}
                  onAuxClick={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                    }
                  }}
                  onContextMenu={(event) => event.preventDefault()}
                  onDoubleClick={handleCanvasDoubleClick}
                  onPointerCancel={handlePointerCancel}
                  onPointerDown={handlePointerDown}
                  onPointerLeave={handlePointerLeave}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                />
              </div>

            </div>
          </section>

          <aside className="relative flex min-h-[320px] flex-col gap-4 border border-[#cfd7df] bg-white p-4 pb-12">
            <div>
              <h2 className="text-sm font-black">参加者</h2>
              <div className="mt-3 flex flex-col gap-2">
                {visiblePeers.map((peer) => (
                  <div className="flex items-center gap-2 rounded-md bg-[#eef2f6] px-3 py-2" key={peer.id}>
                    <span
                      className="h-3 w-3 shrink-0 rounded-full"
                      style={{ backgroundColor: peer.color }}
                    />
                    <span className="min-w-0 truncate text-sm font-semibold">{peer.name}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="border-t border-[#d8dee5] pt-4">
              <h2 className="text-sm font-black text-[#1c1f23]">ツール</h2>
              <div ref={toolMenuRef} className="mt-3 grid w-[144px] grid-cols-2 gap-2">
                {TOOL_GROUPS.map((group) => {
                  const isActiveGroup = group.tools.includes(activeTool);
                  const visibleTool = getToolConfig(isActiveGroup ? activeTool : group.primaryTool);
                  const isMenuOpen = openToolGroupId === group.id;

                  return (
                    <div className="relative" key={group.id}>
                      <button
                        aria-expanded={group.tools.length > 1 ? isMenuOpen : undefined}
                        aria-haspopup={group.tools.length > 1 ? "menu" : undefined}
                        aria-label={group.label}
                        aria-keyshortcuts={group.shortcut}
                        aria-pressed={isActiveGroup}
                        className={
                          "relative flex h-[68px] w-[68px] items-center justify-center overflow-hidden rounded-none border-2 p-0 text-lg font-black transition " +
                          (isActiveGroup
                            ? "border-[#1c1f23] bg-[#c3cad2] text-[#1c1f23]"
                            : "border-[#8d98a5] bg-[#e7ebef] text-[#1c1f23] hover:bg-[#d8dee5]")
                        }
                        title={group.shortcut ? group.label + " (" + group.shortcut + ")" : group.label}
                        type="button"
                        onClick={() => selectToolGroup(group.id, group.tools)}
                      >
                        {visibleTool.spriteIndex !== undefined ? (
                          <span
                            aria-hidden="true"
                            className="tool-icon-pixel block h-full w-full bg-no-repeat"
                            style={getToolIconStyle(visibleTool.spriteIndex)}
                          />
                        ) : (
                          <span className="text-base font-black">{visibleTool.fallbackIcon}</span>
                        )}
                        {group.tools.length > 1 ? (
                          <span className="pointer-events-none absolute bottom-0 right-0 h-3 w-3 border-l-2 border-t-2 border-[#1c1f23] bg-white/85" />
                        ) : null}
                      </button>

                      {group.tools.length > 1 && isMenuOpen ? (
                        <div className="absolute left-0 top-full z-30 mt-2 flex w-[68px] flex-col gap-1 border-2 border-[#1c1f23] bg-white p-1 shadow-lg">
                          {group.tools.map((toolId) => {
                            const tool = getToolConfig(toolId);
                            const isActiveTool = activeTool === toolId;

                            return (
                              <button
                                aria-label={tool.label}
                                aria-keyshortcuts={tool.shortcut}
                                aria-pressed={isActiveTool}
                                className={
                                  "flex h-[56px] w-[56px] items-center justify-center overflow-hidden rounded-none border-2 p-0 transition " +
                                  (isActiveTool
                                    ? "border-[#1c1f23] bg-[#c3cad2]"
                                    : "border-[#8d98a5] bg-[#e7ebef] hover:bg-[#d8dee5]")
                                }
                                key={toolId}
                                title={tool.shortcut ? tool.label + " (" + tool.shortcut + ")" : tool.label}
                                type="button"
                                onClick={() => selectTool(toolId)}
                              >
                                {tool.spriteIndex !== undefined ? (
                                  <span
                                    aria-hidden="true"
                                    className="tool-icon-pixel block h-full w-full bg-no-repeat"
                                    style={getToolIconStyle(tool.spriteIndex)}
                                  />
                                ) : (
                                  <span className="text-base font-black">{tool.fallbackIcon}</span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="mt-auto border-t border-[#d8dee5] pt-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-black text-[#1c1f23]">Layers</h2>
                <button
                  aria-label="レイヤーを追加"
                  className="h-8 w-8 border-2 border-[#1c1f23] bg-[#e7ebef] text-sm font-black transition hover:bg-[#d8dee5]"
                  type="button"
                  onClick={handleAddLayer}
                >
                  +
                </button>
              </div>
              <div className="mt-3 flex max-h-56 flex-col gap-2 overflow-y-auto pr-1">
                {layers.map((layer, index) => {
                  const isActiveLayer = layer.id === activeLayer.id;

                  return (
                    <div
                      className={
                        "grid grid-cols-[28px_minmax(0,1fr)_28px_28px_28px] items-center gap-1 border-2 p-1 " +
                        (isActiveLayer ? "border-[#1c1f23] bg-[#c3cad2]" : "border-[#8d98a5] bg-[#e7ebef]")
                      }
                      key={layer.id}
                    >
                      <button
                        aria-label={layer.visible ? layer.name + " を非表示" : layer.name + " を表示"}
                        aria-pressed={layer.visible}
                        className="h-7 w-7 border border-[#8d98a5] bg-white text-xs font-black transition hover:bg-[#eef2f6]"
                        type="button"
                        onClick={() => handleToggleLayerVisibility(layer.id)}
                      >
                        {layer.visible ? "●" : "○"}
                      </button>
                      <button
                        aria-pressed={isActiveLayer}
                        className="min-w-0 truncate px-2 text-left text-xs font-black"
                        title={layer.name}
                        type="button"
                        onClick={() => selectLayer(layer.id)}
                      >
                        {layer.name}
                      </button>
                      <button
                        aria-label={layer.name + " を上へ移動"}
                        className="h-7 w-7 border border-[#8d98a5] bg-white text-xs font-black transition hover:bg-[#eef2f6] disabled:cursor-not-allowed disabled:opacity-35"
                        disabled={index === 0}
                        type="button"
                        onClick={() => handleMoveLayer(layer.id, -1)}
                      >
                        ↑
                      </button>
                      <button
                        aria-label={layer.name + " を下へ移動"}
                        className="h-7 w-7 border border-[#8d98a5] bg-white text-xs font-black transition hover:bg-[#eef2f6] disabled:cursor-not-allowed disabled:opacity-35"
                        disabled={index === layers.length - 1}
                        type="button"
                        onClick={() => handleMoveLayer(layer.id, 1)}
                      >
                        ↓
                      </button>
                      <button
                        aria-label={layer.name + " を削除"}
                        className="h-7 w-7 border border-[#8d98a5] bg-white text-xs font-black transition hover:bg-[#f8d7dc] disabled:cursor-not-allowed disabled:opacity-35"
                        disabled={layers.length <= 1}
                        type="button"
                        onClick={() => handleDeleteLayer(layer.id)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="pointer-events-none absolute bottom-3 right-3 rounded border border-[#1c1f23] bg-white/90 px-2 py-1 font-mono text-xs font-black text-[#1c1f23] shadow-sm">
              {zoomPercent}%
            </div>
          </aside>
        </section>
      </div>
    </main>
  );
}
