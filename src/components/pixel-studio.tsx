"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import {
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BOARD_SIZE,
  DEFAULT_ROOM_ID,
  EMPTY_PIXEL,
  PALETTE,
  PIXEL_COUNT,
  ROOM_STORAGE_PREFIX,
  createEmptyPixels,
  getUserColor,
  isInsideBoard,
  makeRoomId,
  safeRoomId,
  toIndex,
} from "@/lib/pixel-room";
import { getSupabaseBrowserClient, hasSupabaseEnv } from "@/lib/supabase";

type Point = {
  x: number;
  y: number;
};

type ToolMode = "pencil" | "fill" | "line" | "rectangle" | "circle";

type PixelChange = Point & {
  color: string;
};

type HistoryChange = Point & {
  before: string;
  after: string;
};

type BatchPayload = {
  changes: PixelChange[];
  clientId: string;
  userName: string;
  operation: string;
  at: number;
};

type SnapshotPayload = {
  pixels: string[];
  palette?: string[];
  clientId: string;
  at: number;
};

type PalettePayload = {
  palette: string[];
  clientId: string;
  at: number;
};

type CursorPayload = {
  x: number;
  y: number;
  clientId: string;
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

const CANVAS_SIZE = 768;
const MAX_PALETTE_COLORS = 24;
const MAX_HISTORY = 50;
const STORAGE_CLIENT_ID = "pixel-room:client-id";
const STORAGE_LAST_ROOM = "pixel-room:last-room";
const STORAGE_USER_NAME = "pixel-room:user-name";
const STORAGE_PALETTE_PREFIX = "pixel-room:palette:";

const TOOLS: Array<{ id: ToolMode; icon: string; label: string }> = [
  { id: "pencil", icon: "P", label: "ペン" },
  { id: "fill", icon: "F", label: "バケツ" },
  { id: "line", icon: "/", label: "直線" },
  { id: "rectangle", icon: "□", label: "四角" },
  { id: "circle", icon: "○", label: "円" },
];

function isHexColor(value: string) {
  return /^#[0-9a-f]{6}$/i.test(value);
}

function normalizeHexColor(value: string) {
  const trimmed = value.trim();

  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }

  if (/^[0-9a-f]{6}$/i.test(trimmed)) {
    return "#" + trimmed.toLowerCase();
  }

  return null;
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
  return limited.length > 0 ? limited : [EMPTY_PIXEL];
}

function isPixelSnapshot(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length === PIXEL_COUNT &&
    value.every((item) => typeof item === "string")
  );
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

function readStoredPixels(roomId: string) {
  if (typeof window === "undefined") {
    return createEmptyPixels();
  }

  try {
    const raw = window.localStorage.getItem(ROOM_STORAGE_PREFIX + roomId);
    const parsed = raw ? JSON.parse(raw) : null;
    return isPixelSnapshot(parsed) ? parsed : createEmptyPixels();
  } catch {
    return createEmptyPixels();
  }
}

function readStoredPalette(roomId: string) {
  if (typeof window === "undefined") {
    return sanitizePalette(PALETTE);
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_PALETTE_PREFIX + roomId);
    return sanitizePalette(raw ? JSON.parse(raw) : PALETTE);
  } catch {
    return sanitizePalette(PALETTE);
  }
}

function getInitialClientId() {
  if (typeof window === "undefined") {
    return "server";
  }

  const existing = window.localStorage.getItem(STORAGE_CLIENT_ID);

  if (existing) {
    return existing;
  }

  const next = globalThis.crypto?.randomUUID?.() ?? makeRoomId();
  window.localStorage.setItem(STORAGE_CLIENT_ID, next);
  return next;
}

function pointKey(point: Point) {
  return point.x + ":" + point.y;
}

function uniquePoints(points: Point[]) {
  const seen = new Set<string>();
  const unique: Point[] = [];

  points.forEach((point) => {
    if (!isInsideBoard(point.x, point.y)) {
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

function getLinePoints(start: Point, end: Point) {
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

  return uniquePoints(points);
}

function getRectanglePoints(start: Point, end: Point) {
  const xMin = Math.min(start.x, end.x);
  const xMax = Math.max(start.x, end.x);
  const yMin = Math.min(start.y, end.y);
  const yMax = Math.max(start.y, end.y);
  const points: Point[] = [];

  for (let x = xMin; x <= xMax; x += 1) {
    points.push({ x, y: yMin }, { x, y: yMax });
  }

  for (let y = yMin; y <= yMax; y += 1) {
    points.push({ x: xMin, y }, { x: xMax, y });
  }

  return uniquePoints(points);
}

function getCirclePoints(start: Point, end: Point) {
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

      if (Math.abs(distance - radius) <= 0.62) {
        points.push({ x, y });
      }
    }
  }

  return uniquePoints(points);
}

function getShapePoints(tool: ToolMode, start: Point, end: Point) {
  if (tool === "line") {
    return getLinePoints(start, end);
  }

  if (tool === "rectangle") {
    return getRectanglePoints(start, end);
  }

  if (tool === "circle") {
    return getCirclePoints(start, end);
  }

  return [end];
}

function getFillPoints(pixels: string[], start: Point) {
  const targetColor = pixels[toIndex(start.x, start.y)];
  const points: Point[] = [];
  const queue: Point[] = [start];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const point = queue.shift();

    if (!point || !isInsideBoard(point.x, point.y)) {
      continue;
    }

    const key = pointKey(point);

    if (visited.has(key)) {
      continue;
    }

    visited.add(key);

    if (pixels[toIndex(point.x, point.y)] !== targetColor) {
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

export default function PixelStudio() {
  const [clientId] = useState(getInitialClientId);
  const [activeRoomId, setActiveRoomId] = useState(readInitialRoomId);
  const [roomInput, setRoomInput] = useState(readInitialRoomId);
  const [userName, setUserName] = useState(() => readInitialUserName(clientId));
  const [activeTool, setActiveTool] = useState<ToolMode>("pencil");
  const [isPaletteDeleteMode, setIsPaletteDeleteMode] = useState(false);
  const [selectedColor, setSelectedColor] = useState<string>(PALETTE[0]);
  const [newPaletteColor, setNewPaletteColor] = useState<string>(PALETTE[0]);
  const [palette, setPalette] = useState<string[]>(() => readStoredPalette(readInitialRoomId()));
  const [pixels, setPixels] = useState(() => readStoredPixels(readInitialRoomId()));
  const [previewCells, setPreviewCells] = useState<Point[]>([]);
  const [hoverCell, setHoverCell] = useState<Point | null>(null);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [remoteCursors, setRemoteCursors] = useState<Record<string, CursorPayload>>({});
  const [connectionState, setConnectionState] = useState<ConnectionState>(() =>
    hasSupabaseEnv() ? "connecting" : "offline",
  );
  const [copyLabel, setCopyLabel] = useState("コピー");

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const pixelsRef = useRef(pixels);
  const paletteRef = useRef(palette);
  const userNameRef = useRef(userName);
  const historyRef = useRef<HistoryChange[][]>([]);
  const redoHistoryRef = useRef<HistoryChange[][]>([]);
  const strokeChangesRef = useRef<Map<number, HistoryChange>>(new Map());
  const isPointerDownRef = useRef(false);
  const dragStartRef = useRef<Point | null>(null);
  const dragEndRef = useRef<Point | null>(null);
  const lastPaintedPointRef = useRef<Point | null>(null);
  const lastCursorSentRef = useRef(0);

  const userColor = useMemo(() => getUserColor(clientId), [clientId]);
  const displayName = userName.trim() || "Guest";
  const supabaseReady = hasSupabaseEnv();
  const activeToolLabel = TOOLS.find((tool) => tool.id === activeTool)?.label ?? "ペン";
  const localPeer = useMemo(
    () => ({ id: clientId, name: displayName, color: userColor }),
    [clientId, displayName, userColor],
  );
  const visiblePeers = supabaseReady ? (peers.length > 0 ? peers : [localPeer]) : [localPeer];

  const inviteUrl = useMemo(() => {
    if (typeof window === "undefined") {
      return "";
    }

    const url = new URL(window.location.href);
    url.searchParams.set("room", activeRoomId);
    return url.toString();
  }, [activeRoomId]);

  const paintedPixels = useMemo(
    () => pixels.reduce((count, pixel) => count + (pixel !== EMPTY_PIXEL ? 1 : 0), 0),
    [pixels],
  );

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

  const resetHistory = useCallback(() => {
    historyRef.current = [];
    redoHistoryRef.current = [];
    strokeChangesRef.current.clear();
    setUndoDepth(0);
    setRedoDepth(0);
  }, []);

  const pushHistory = useCallback((changes: HistoryChange[]) => {
    const filtered = changes.filter((change) => change.before !== change.after);

    if (filtered.length === 0) {
      return;
    }

    historyRef.current = [...historyRef.current, filtered].slice(-MAX_HISTORY);
    redoHistoryRef.current = [];
    setUndoDepth(historyRef.current.length);
    setRedoDepth(0);
  }, []);

  const replacePixels = useCallback((nextPixels: string[]) => {
    pixelsRef.current = nextPixels;
    setPixels(nextPixels);
  }, []);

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

  const replacePalette = useCallback(
    (nextPaletteValue: unknown, shouldBroadcast = false) => {
      const nextPalette = sanitizePalette(nextPaletteValue);
      paletteRef.current = nextPalette;
      setPalette(nextPalette);
      setSelectedColor((current) => (nextPalette.includes(current) ? current : nextPalette[0]));

      if (shouldBroadcast) {
        sendRealtime("palette", {
          palette: nextPalette,
          clientId,
          at: Date.now(),
        } satisfies PalettePayload);
      }
    },
    [clientId, sendRealtime],
  );

  const applyRemoteChanges = useCallback(
    (changes: PixelChange[]) => {
      const next = [...pixelsRef.current];
      let hasChanges = false;

      changes.forEach((change) => {
        if (!isInsideBoard(change.x, change.y) || typeof change.color !== "string") {
          return;
        }

        const index = toIndex(change.x, change.y);

        if (next[index] === change.color) {
          return;
        }

        next[index] = change.color;
        hasChanges = true;
      });

      if (hasChanges) {
        replacePixels(next);
      }
    },
    [replacePixels],
  );

  const commitCells = useCallback(
    (
      points: Point[],
      color: string,
      options: { recordHistory?: boolean; broadcast?: boolean; operation?: string } = {},
    ) => {
      const normalizedColor = normalizeHexColor(color) ?? color;
      const next = [...pixelsRef.current];
      const changes: HistoryChange[] = [];
      const batchChanges: PixelChange[] = [];
      const seen = new Set<number>();

      points.forEach((point) => {
        if (!isInsideBoard(point.x, point.y)) {
          return;
        }

        const index = toIndex(point.x, point.y);

        if (seen.has(index) || next[index] === normalizedColor) {
          return;
        }

        seen.add(index);
        changes.push({
          x: point.x,
          y: point.y,
          before: next[index],
          after: normalizedColor,
        });
        batchChanges.push({ x: point.x, y: point.y, color: normalizedColor });
        next[index] = normalizedColor;
      });

      if (changes.length === 0) {
        return [];
      }

      replacePixels(next);

      if (options.recordHistory !== false) {
        pushHistory(changes);
      }

      if (options.broadcast !== false) {
        sendRealtime("batch", {
          changes: batchChanges,
          clientId,
          userName: displayName,
          operation: options.operation ?? activeTool,
          at: Date.now(),
        } satisfies BatchPayload);
      }

      return changes;
    },
    [activeTool, clientId, displayName, pushHistory, replacePixels, sendRealtime],
  );

  const recordStrokeChanges = useCallback((changes: HistoryChange[]) => {
    changes.forEach((change) => {
      const index = toIndex(change.x, change.y);
      const existing = strokeChangesRef.current.get(index);

      strokeChangesRef.current.set(index, {
        x: change.x,
        y: change.y,
        before: existing?.before ?? change.before,
        after: change.after,
      });
    });
  }, []);

  const paintPencilTo = useCallback(
    (point: Point) => {
      const from = lastPaintedPointRef.current ?? point;
      const points = getLinePoints(from, point);
      const changes = commitCells(points, selectedColor, {
        recordHistory: false,
        operation: "pencil",
      });

      recordStrokeChanges(changes);
      lastPaintedPointRef.current = point;
    },
    [commitCells, recordStrokeChanges, selectedColor],
  );

  const finishPencilStroke = useCallback(() => {
    const changes = [...strokeChangesRef.current.values()];
    pushHistory(changes);
    strokeChangesRef.current.clear();
  }, [pushHistory]);

  const fillFrom = useCallback(
    (point: Point) => {
      const points = getFillPoints(pixelsRef.current, point);
      commitCells(points, selectedColor, { operation: "fill" });
    },
    [commitCells, selectedColor],
  );

  const handleUndo = useCallback(() => {
    const operation = historyRef.current[historyRef.current.length - 1];

    if (!operation) {
      return;
    }

    historyRef.current = historyRef.current.slice(0, -1);
    setUndoDepth(historyRef.current.length);

    const next = [...pixelsRef.current];
    const reverted: PixelChange[] = [];
    const redoable: HistoryChange[] = [];

    operation.forEach((change) => {
      if (!isInsideBoard(change.x, change.y)) {
        return;
      }

      const index = toIndex(change.x, change.y);

      if (next[index] !== change.after) {
        return;
      }

      next[index] = change.before;
      reverted.push({ x: change.x, y: change.y, color: change.before });
      redoable.push(change);
    });

    if (reverted.length === 0) {
      setRedoDepth(redoHistoryRef.current.length);
      return;
    }

    redoHistoryRef.current = [...redoHistoryRef.current, redoable].slice(-MAX_HISTORY);
    setRedoDepth(redoHistoryRef.current.length);
    replacePixels(next);
    sendRealtime("batch", {
      changes: reverted,
      clientId,
      userName: displayName,
      operation: "undo",
      at: Date.now(),
    } satisfies BatchPayload);
  }, [clientId, displayName, replacePixels, sendRealtime]);

  const handleRedo = useCallback(() => {
    const operation = redoHistoryRef.current[redoHistoryRef.current.length - 1];

    if (!operation) {
      return;
    }

    redoHistoryRef.current = redoHistoryRef.current.slice(0, -1);
    setRedoDepth(redoHistoryRef.current.length);

    const next = [...pixelsRef.current];
    const applied: PixelChange[] = [];
    const historyChanges: HistoryChange[] = [];

    operation.forEach((change) => {
      if (!isInsideBoard(change.x, change.y)) {
        return;
      }

      const index = toIndex(change.x, change.y);

      if (next[index] !== change.before) {
        return;
      }

      next[index] = change.after;
      applied.push({ x: change.x, y: change.y, color: change.after });
      historyChanges.push(change);
    });

    if (applied.length === 0) {
      return;
    }

    historyRef.current = [...historyRef.current, historyChanges].slice(-MAX_HISTORY);
    setUndoDepth(historyRef.current.length);
    replacePixels(next);
    sendRealtime("batch", {
      changes: applied,
      clientId,
      userName: displayName,
      operation: "redo",
      at: Date.now(),
    } satisfies BatchPayload);
  }, [clientId, displayName, replacePixels, sendRealtime]);

  useEffect(() => {
    pixelsRef.current = pixels;
  }, [pixels]);

  useEffect(() => {
    paletteRef.current = palette;
  }, [palette]);

  useEffect(() => {
    userNameRef.current = userName;
  }, [userName]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    window.localStorage.setItem(STORAGE_LAST_ROOM, activeRoomId);
    window.localStorage.setItem(STORAGE_USER_NAME, displayName);
    window.localStorage.setItem(ROOM_STORAGE_PREFIX + activeRoomId, JSON.stringify(pixels));
    window.localStorage.setItem(STORAGE_PALETTE_PREFIX + activeRoomId, JSON.stringify(palette));
  }, [activeRoomId, displayName, palette, pixels]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;

      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }

      const key = event.key.toLowerCase();

      if ((event.ctrlKey || event.metaKey) && ((key === "z" && event.shiftKey) || key === "y")) {
        event.preventDefault();
        handleRedo();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && key === "z" && !event.shiftKey) {
        event.preventDefault();
        handleUndo();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleRedo, handleUndo]);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();

    if (!supabase) {
      return;
    }

    const channel = supabase.channel("room:" + activeRoomId, {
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

        if (payload.clientId === clientId || !Array.isArray(payload.changes)) {
          return;
        }

        applyRemoteChanges(payload.changes);
      })
      .on("broadcast", { event: "palette" }, (message) => {
        const payload = message.payload as PalettePayload;

        if (payload.clientId === clientId || !Array.isArray(payload.palette)) {
          return;
        }

        replacePalette(payload.palette, false);
      })
      .on("broadcast", { event: "snapshot" }, (message) => {
        const payload = message.payload as SnapshotPayload;

        if (payload.clientId === clientId || !isPixelSnapshot(payload.pixels)) {
          return;
        }

        replacePixels(payload.pixels);

        if (Array.isArray(payload.palette)) {
          replacePalette(payload.palette, false);
        }
      })
      .on("broadcast", { event: "snapshot-request" }, (message) => {
        const payload = message.payload as { clientId?: string };

        if (payload.clientId === clientId) {
          return;
        }

        void channel.send({
          type: "broadcast",
          event: "snapshot",
          payload: {
            pixels: pixelsRef.current,
            palette: paletteRef.current,
            clientId,
            at: Date.now(),
          } satisfies SnapshotPayload,
        });
      })
      .on("broadcast", { event: "cursor" }, (message) => {
        const payload = message.payload as CursorPayload;

        if (payload.clientId === clientId) {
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
            payload: { clientId, at: Date.now() },
          });
        }

        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          setConnectionState("error");
        }
      });

    channelRef.current = channel;

    return () => {
      channelRef.current = null;
      void channel.untrack();
      void supabase.removeChannel(channel);
    };
  }, [activeRoomId, applyRemoteChanges, clientId, replacePalette, replacePixels, userColor]);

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
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");

    if (!canvas || !context) {
      return;
    }

    const cell = CANVAS_SIZE / BOARD_SIZE;
    context.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

    pixels.forEach((pixel, index) => {
      const x = index % BOARD_SIZE;
      const y = Math.floor(index / BOARD_SIZE);
      context.fillStyle = pixel;
      context.fillRect(x * cell, y * cell, cell, cell);
    });

    context.strokeStyle = "rgba(28, 31, 35, 0.12)";
    context.lineWidth = 1;

    for (let line = 0; line <= BOARD_SIZE; line += 4) {
      const position = Math.round(line * cell) + 0.5;
      context.beginPath();
      context.moveTo(position, 0);
      context.lineTo(position, CANVAS_SIZE);
      context.stroke();
      context.beginPath();
      context.moveTo(0, position);
      context.lineTo(CANVAS_SIZE, position);
      context.stroke();
    }

    if (previewCells.length > 0) {
      context.save();
      context.globalAlpha = 0.62;
      context.fillStyle = selectedColor;
      previewCells.forEach((point) => {
        context.fillRect(point.x * cell, point.y * cell, cell, cell);
      });
      context.restore();
    }

    if (hoverCell && previewCells.length === 0 && isInsideBoard(hoverCell.x, hoverCell.y)) {
      const x = hoverCell.x * cell;
      const y = hoverCell.y * cell;
      context.save();
      context.globalAlpha = 0.46;
      context.fillStyle = selectedColor;
      context.fillRect(x, y, cell, cell);
      context.globalAlpha = 1;
      context.strokeStyle = "rgba(28, 31, 35, 0.72)";
      context.lineWidth = 3;
      context.strokeRect(x + 2, y + 2, cell - 4, cell - 4);
      context.restore();
    }

    Object.values(remoteCursors).forEach((cursor) => {
      if (!isInsideBoard(cursor.x, cursor.y)) {
        return;
      }

      const x = cursor.x * cell;
      const y = cursor.y * cell;
      const name = cursor.userName || "Guest";

      context.strokeStyle = cursor.color;
      context.lineWidth = 4;
      context.strokeRect(x + 2, y + 2, cell - 4, cell - 4);
      context.font = "600 13px system-ui, sans-serif";
      const labelWidth = Math.min(118, context.measureText(name).width + 18);
      const labelX = Math.min(CANVAS_SIZE - labelWidth - 4, x + 4);
      const labelY = Math.max(24, y - 6);
      context.fillStyle = "rgba(28, 31, 35, 0.88)";
      context.fillRect(labelX, labelY - 18, labelWidth, 20);
      context.fillStyle = "#ffffff";
      context.fillText(name.slice(0, 16), labelX + 9, labelY - 4);
    });
  }, [hoverCell, pixels, previewCells, remoteCursors, selectedColor]);

  const getCanvasCell = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;

    if (!canvas) {
      return null;
    }

    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((event.clientX - rect.left) / rect.width) * BOARD_SIZE);
    const y = Math.floor(((event.clientY - rect.top) / rect.height) * BOARD_SIZE);

    if (!isInsideBoard(x, y)) {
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
        userName: displayName,
        color: userColor,
        at: now,
      } satisfies CursorPayload);
    },
    [clientId, displayName, sendRealtime, userColor],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);

    const cell = getCanvasCell(event);

    if (!cell) {
      setHoverCell(null);
      return;
    }

    setHoverCell(cell);
    sendCursor(cell.x, cell.y);

    if (activeTool === "fill") {
      fillFrom(cell);
      return;
    }

    isPointerDownRef.current = true;
    dragStartRef.current = cell;
    dragEndRef.current = cell;

    if (activeTool === "pencil") {
      strokeChangesRef.current.clear();
      lastPaintedPointRef.current = cell;
      paintPencilTo(cell);
      return;
    }

    setPreviewCells(getShapePoints(activeTool, cell, cell));
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const cell = getCanvasCell(event);

    if (!cell) {
      setHoverCell(null);
      return;
    }

    setHoverCell(cell);
    sendCursor(cell.x, cell.y);

    if (!isPointerDownRef.current) {
      return;
    }

    dragEndRef.current = cell;

    if (activeTool === "pencil") {
      paintPencilTo(cell);
      return;
    }

    const start = dragStartRef.current;

    if (!start) {
      return;
    }

    setPreviewCells(getShapePoints(activeTool, start, cell));
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const start = dragStartRef.current;
    const end = getCanvasCell(event) ?? dragEndRef.current ?? start;

    if (activeTool === "pencil") {
      finishPencilStroke();
    } else if (start && end && activeTool !== "fill") {
      const points = getShapePoints(activeTool, start, end);
      commitCells(points, selectedColor, { operation: activeTool });
    }

    isPointerDownRef.current = false;
    dragStartRef.current = null;
    dragEndRef.current = null;
    lastPaintedPointRef.current = null;
    setHoverCell(end ?? null);
    setPreviewCells([]);

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    isPointerDownRef.current = false;
    dragStartRef.current = null;
    dragEndRef.current = null;
    lastPaintedPointRef.current = null;
    strokeChangesRef.current.clear();
    setHoverCell(null);
    setPreviewCells([]);

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handlePointerLeave = () => {
    if (!isPointerDownRef.current) {
      setHoverCell(null);
    }
  };

  const handleJoinRoom = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextRoom = safeRoomId(roomInput);
    setConnectionState(supabaseReady ? "connecting" : "offline");
    setRoomInput(nextRoom);
    setActiveRoomId(nextRoom);
    replacePixels(readStoredPixels(nextRoom));
    replacePalette(readStoredPalette(nextRoom), false);
    resetHistory();
    setRemoteCursors({});
    setHoverCell(null);
    setPreviewCells([]);
  };

  const handleCreateRoom = () => {
    const nextRoom = makeRoomId();
    const blank = createEmptyPixels();
    setConnectionState(supabaseReady ? "connecting" : "offline");
    setRoomInput(nextRoom);
    setActiveRoomId(nextRoom);
    replacePixels(blank);
    replacePalette(PALETTE, false);
    resetHistory();
    setRemoteCursors({});
    setHoverCell(null);
    setPreviewCells([]);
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
    replacePalette(nextPalette, true);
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

    replacePalette(nextPalette, true);
  };

  const handleClear = () => {
    const points: Point[] = [];

    for (let y = 0; y < BOARD_SIZE; y += 1) {
      for (let x = 0; x < BOARD_SIZE; x += 1) {
        points.push({ x, y });
      }
    }

    commitCells(points, EMPTY_PIXEL, { operation: "clear" });
  };

  const handleExport = () => {
    const scale = 16;
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = BOARD_SIZE * scale;
    exportCanvas.height = BOARD_SIZE * scale;
    const context = exportCanvas.getContext("2d");

    if (!context) {
      return;
    }

    pixelsRef.current.forEach((pixel, index) => {
      const x = index % BOARD_SIZE;
      const y = Math.floor(index / BOARD_SIZE);
      context.fillStyle = pixel;
      context.fillRect(x * scale, y * scale, scale, scale);
    });

    const link = document.createElement("a");
    link.download = activeRoomId + ".png";
    link.href = exportCanvas.toDataURL("image/png");
    link.click();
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
          <aside className="flex flex-col gap-4 border border-[#cfd7df] bg-white p-4">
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
              <div className="grid grid-cols-2 gap-2">
                <button
                  className="h-11 rounded-md bg-[#1c1f23] px-3 font-bold text-white transition hover:bg-[#30363d]"
                  type="submit"
                >
                  入室
                </button>
                <button
                  className="h-11 rounded-md border border-[#1c1f23] bg-white px-3 font-bold transition hover:bg-[#eef2f6]"
                  type="button"
                  onClick={handleCreateRoom}
                >
                  作成
                </button>
              </div>
            </form>

            <div className="flex flex-col gap-2 border-t border-[#d8dee5] pt-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-black">ツール</h2>
                <span className="text-xs font-semibold text-[#68717c]">{activeToolLabel}</span>
              </div>
              <div className="grid grid-cols-5 gap-2">
                {TOOLS.map((tool) => (
                  <button
                    aria-label={tool.label}
                    aria-pressed={activeTool === tool.id}
                    className={
                      "flex aspect-square items-center justify-center rounded-md border text-lg font-black transition " +
                      (activeTool === tool.id
                        ? "border-[#1c1f23] bg-[#1c1f23] text-white"
                        : "border-[#cfd7df] bg-white text-[#1c1f23] hover:bg-[#eef2f6]")
                    }
                    key={tool.id}
                    title={tool.label}
                    type="button"
                    onClick={() => setActiveTool(tool.id)}
                  >
                    {tool.icon}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2 border-t border-[#d8dee5] pt-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-black">パレット</h2>
                  <span className="font-mono text-xs text-[#68717c]">{selectedColor}</span>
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
                  削除モード
                </button>
              </div>
              <div className="grid grid-cols-6 gap-2">
                {palette.map((color) => (
                  <button
                    aria-label={isPaletteDeleteMode ? "色 " + color + " を削除" : "色 " + color}
                    className={
                      "relative aspect-square w-full rounded-md border-2 swatch-shadow transition " +
                      (isPaletteDeleteMode
                        ? "border-[#e84855] hover:scale-95"
                        : selectedColor === color
                          ? "border-[#1c1f23]"
                          : "border-transparent")
                    }
                    disabled={isPaletteDeleteMode && palette.length <= 1}
                    key={color}
                    style={{ backgroundColor: color }}
                    title={isPaletteDeleteMode ? "削除" : color}
                    type="button"
                    onClick={() => {
                      if (isPaletteDeleteMode) {
                        handleDeletePaletteColor(color);
                        return;
                      }

                      setSelectedColor(color);
                      setNewPaletteColor(color);
                    }}
                  >
                    {isPaletteDeleteMode ? (
                      <span className="absolute inset-0 flex items-center justify-center rounded-md bg-white/75 text-xs font-black text-[#b4232e]">
                        削除
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-[44px_minmax(0,1fr)_44px] gap-2 pt-1">
                <input
                  aria-label="追加する色"
                  className="h-11 w-11 rounded-md border border-[#cfd7df] bg-white p-1"
                  type="color"
                  value={isHexColor(newPaletteColor) ? newPaletteColor : selectedColor}
                  onChange={(event) => setNewPaletteColor(event.target.value)}
                />
                <input
                  className="h-11 rounded-md border border-[#cfd7df] px-3 font-mono text-sm outline-none"
                  maxLength={7}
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
            </div>

            <div className="grid grid-cols-4 gap-2 border-t border-[#d8dee5] pt-4">
              <button
                aria-label="元に戻す"
                className="h-11 rounded-md border border-[#cfd7df] bg-white px-3 text-xl font-black transition hover:bg-[#eef2f6] disabled:cursor-not-allowed disabled:opacity-40"
                disabled={undoDepth === 0}
                title="Ctrl+Z"
                type="button"
                onClick={handleUndo}
              >
                ↶
              </button>
              <button
                aria-label="やり直す"
                className="h-11 rounded-md border border-[#cfd7df] bg-white px-3 text-xl font-black transition hover:bg-[#eef2f6] disabled:cursor-not-allowed disabled:opacity-40"
                disabled={redoDepth === 0}
                title="Ctrl+Y / Ctrl+Shift+Z"
                type="button"
                onClick={handleRedo}
              >
                ↷
              </button>
              <button
                className="h-11 rounded-md border border-[#cfd7df] bg-white px-3 font-bold transition hover:bg-[#eef2f6]"
                type="button"
                onClick={handleExport}
              >
                PNG
              </button>
              <button
                className="h-11 rounded-md border border-[#e84855] bg-white px-3 font-bold text-[#b4232e] transition hover:bg-[#fff1f2]"
                type="button"
                onClick={handleClear}
              >
                クリア
              </button>
            </div>
          </aside>

          <section className="flex min-w-0 flex-col gap-3 border border-[#cfd7df] bg-white p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#d8dee5] pb-3 text-sm">
              <div className="flex flex-wrap gap-2">
                <span className="rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                  {BOARD_SIZE} x {BOARD_SIZE}
                </span>
                <span className="rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                  {paintedPixels} px
                </span>
                <span className="rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                  Undo {undoDepth}
                </span>
                <span className="rounded-md bg-[#eef2f6] px-3 py-2 font-bold">
                  Redo {redoDepth}
                </span>
              </div>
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

            <div className="flex min-h-[320px] flex-1 items-center justify-center bg-[#eef2f6] p-2 sm:p-4">
              <canvas
                aria-label="ピクセルキャンバス"
                className="pixel-canvas aspect-square w-full max-w-[min(76vh,760px)] cursor-crosshair border border-[#1c1f23] bg-white"
                height={CANVAS_SIZE}
                ref={canvasRef}
                tabIndex={0}
                width={CANVAS_SIZE}
                onPointerCancel={handlePointerCancel}
                onPointerDown={handlePointerDown}
                onPointerLeave={handlePointerLeave}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
              />
            </div>
          </section>

          <aside className="flex flex-col gap-4 border border-[#cfd7df] bg-white p-4">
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

            <div className="border-t border-[#d8dee5] pt-4 text-sm text-[#68717c]">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-md bg-[#f5f7f8] p-3">
                  <p className="text-xs font-semibold text-[#68717c]">最大想定</p>
                  <p className="mt-1 text-xl font-black text-[#1c1f23]">10人</p>
                </div>
                <div className="rounded-md bg-[#f5f7f8] p-3">
                  <p className="text-xs font-semibold text-[#68717c]">ツール</p>
                  <p className="mt-1 text-xl font-black text-[#1c1f23]">5種</p>
                </div>
              </div>
            </div>
          </aside>
        </section>
      </div>
    </main>
  );
}
