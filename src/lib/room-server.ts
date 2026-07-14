import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_CANVAS_SIZE,
  getPixelCount,
  getUserColor,
  isCanvasSize,
  type CanvasSize,
} from "@/lib/pixel-room";
import { hashParticipantSessionToken } from "@/lib/room-crypto";
import { getSupabaseServerClient } from "@/lib/supabase-server";

export const MAX_ROOM_LAYERS = 64;
export const MAX_CHANGES_PER_REQUEST = 10_000;
const DATABASE_PAGE_SIZE = 1_000;
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const USER_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const ROOM_ID_PATTERN = /^room-[a-z0-9-]{6,64}$/;
const PARTICIPANT_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;

export type RoomAccessMode = "link" | "password";

export type PreparedRoomLayer = {
  id: string;
  name: string;
  visible: boolean;
  blendMode: string;
  opacity: number;
  pixels: Record<string, string>;
};

export type RoomRecord = {
  id: string;
  invite_code: string;
  channel_secret: string | null;
  access_mode: RoomAccessMode;
  password_hash: string | null;
  password_ciphertext: string | null;
  canvas_size: number;
  max_participants: number;
  revision: number;
  deleted_at: string | null;
};

export class RoomApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function getRoomServerClient() {
  const client = getSupabaseServerClient();

  if (!client) {
    throw new RoomApiError(
      500,
      "server_not_configured",
      "The Supabase server environment is not configured.",
    );
  }

  return client;
}

export async function readRequestObject(request: Request) {
  const contentLength = Number(request.headers.get("content-length") ?? "0");

  if (Number.isFinite(contentLength) && contentLength > 10 * 1024 * 1024) {
    throw new RoomApiError(413, "body_too_large", "The request body is too large.");
  }

  try {
    const value: unknown = await request.json();

    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Expected an object.");
    }

    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RoomApiError) {
      throw error;
    }

    throw new RoomApiError(400, "invalid_json", "A JSON object is required.");
  }
}

export function normalizeRoomId(value: unknown) {
  const roomId = typeof value === "string" ? value.trim().toLowerCase() : "";

  if (!ROOM_ID_PATTERN.test(roomId)) {
    throw new RoomApiError(400, "invalid_room_id", "The room ID is invalid.");
  }

  return roomId;
}

export function normalizeParticipantId(value: unknown) {
  const participantId = typeof value === "string" ? value.trim() : "";

  if (!PARTICIPANT_ID_PATTERN.test(participantId)) {
    throw new RoomApiError(
      400,
      "invalid_participant_id",
      "The participant ID is invalid.",
    );
  }

  return participantId;
}

export function normalizeDisplayName(value: unknown, participantId: string) {
  const displayName = typeof value === "string" ? value.trim().slice(0, 32) : "";
  return displayName || "Guest " + participantId.slice(0, 4);
}

export function normalizeUserColor(value: unknown, participantId: string) {
  const color = typeof value === "string" ? value.trim().toLowerCase() : "";
  return USER_COLOR_PATTERN.test(color) ? color : getUserColor(participantId);
}

export function normalizeSessionToken(value: unknown) {
  const token = typeof value === "string" ? value.trim() : "";

  if (!/^[a-zA-Z0-9_-]{40,128}$/.test(token)) {
    throw new RoomApiError(401, "invalid_session", "The room session is invalid.");
  }

  return token;
}

export function normalizePassword(value: unknown, required: boolean) {
  const password = typeof value === "string" ? value : "";

  if (password.length > 128) {
    throw new RoomApiError(
      400,
      "invalid_password",
      "The password must be 128 characters or fewer.",
    );
  }

  if (required && password.length === 0) {
    throw new RoomApiError(401, "password_required", "A room password is required.");
  }

  return password;
}

export function parseAccessMode(value: unknown): RoomAccessMode {
  if (value === "password") {
    return "password";
  }

  if (value === undefined || value === "link") {
    return "link";
  }

  throw new RoomApiError(400, "invalid_access_mode", "The access mode is invalid.");
}

export function parseCanvasSize(value: unknown): CanvasSize {
  const numericValue = typeof value === "string" ? Number(value) : value;

  if (!isCanvasSize(numericValue)) {
    throw new RoomApiError(
      400,
      "invalid_canvas_size",
      "The canvas size must be 16, 32, 64, 128, or 256.",
    );
  }

  return numericValue;
}

function normalizeLayerId(value: unknown, index: number, usedIds: Set<string>) {
  const candidate =
    typeof value === "string"
      ? value.trim().replace(/[^a-zA-Z0-9._:-]/g, "-").slice(0, 80)
      : "";
  let layerId = candidate || "layer-" + (index + 1);
  let suffix = 2;

  while (usedIds.has(layerId)) {
    layerId = (candidate || "layer-" + (index + 1)) + "-" + suffix;
    suffix += 1;
  }

  usedIds.add(layerId);
  return layerId;
}

export function parseRoomLayers(
  value: unknown,
  canvasSize: CanvasSize = DEFAULT_CANVAS_SIZE,
): PreparedRoomLayer[] {
  if (value === undefined) {
    return [
      {
        id: "layer-1",
        name: "Layer 1",
        visible: true,
        blendMode: "normal",
        opacity: 100,
        pixels: {},
      },
    ];
  }

  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ROOM_LAYERS) {
    throw new RoomApiError(
      400,
      "invalid_layers",
      "A room must contain between 1 and 64 layers.",
    );
  }

  const usedIds = new Set<string>();
  const pixelCount = getPixelCount(canvasSize);

  return value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new RoomApiError(400, "invalid_layers", "A layer is invalid.");
    }

    const layer = item as Record<string, unknown>;
    const id = normalizeLayerId(layer.id, index, usedIds);
    const candidateName =
      typeof layer.name === "string" ? layer.name.trim().slice(0, 32) : "";
    const name = candidateName || "Layer " + (index + 1);
    const visible = layer.visible !== false;
    const blendMode =
      typeof layer.blendMode === "string" &&
      /^[a-z][a-z0-9_-]{0,31}$/.test(layer.blendMode)
        ? layer.blendMode
        : "normal";
    const opacityValue =
      typeof layer.opacity === "number" && Number.isFinite(layer.opacity)
        ? Math.round(layer.opacity)
        : 100;
    const opacity = Math.max(0, Math.min(100, opacityValue));
    const pixelValue = layer.pixels;

    if (
      !pixelValue ||
      typeof pixelValue !== "object" ||
      Array.isArray(pixelValue)
    ) {
      throw new RoomApiError(
        400,
        "invalid_layer_pixels",
        "Layer pixels must be an object.",
      );
    }

    const pixels: Record<string, string> = {};

    for (const [indexKey, colorValue] of Object.entries(pixelValue)) {
      const pixelIndex = Number(indexKey);
      const color =
        typeof colorValue === "string" ? colorValue.trim().toLowerCase() : "";

      if (
        !Number.isInteger(pixelIndex) ||
        pixelIndex < 0 ||
        pixelIndex >= pixelCount ||
        !HEX_COLOR_PATTERN.test(color)
      ) {
        throw new RoomApiError(
          400,
          "invalid_layer_pixels",
          "A layer contains an invalid pixel.",
        );
      }

      pixels[String(pixelIndex)] = color.endsWith("ff")
        ? color.slice(0, 7)
        : color;
    }

    return { id, name, visible, blendMode, opacity, pixels };
  });
}

export async function findRoomByInviteCode(
  client: SupabaseClient,
  inviteCode: string,
) {
  const { data, error } = await client
    .from("rooms")
    .select(
      "id,invite_code,channel_secret,access_mode,password_hash,password_ciphertext,canvas_size,max_participants,revision,deleted_at",
    )
    .eq("invite_code", inviteCode)
    .maybeSingle();

  if (error) {
    throw new RoomApiError(500, "database_error", error.message);
  }

  return (data as RoomRecord | null) ?? null;
}

export async function authorizeRoomSession(
  client: SupabaseClient,
  roomId: string,
  participantId: string,
  sessionToken: string,
) {
  const tokenHash = hashParticipantSessionToken(sessionToken);
  const { data, error } = await client
    .from("room_participants")
    .select("expires_at")
    .eq("room_id", roomId)
    .eq("participant_id", participantId)
    .eq("session_token_hash", tokenHash)
    .maybeSingle();

  if (error) {
    throw new RoomApiError(500, "database_error", error.message);
  }

  const expiresAt =
    data && typeof data.expires_at === "string"
      ? Date.parse(data.expires_at)
      : Number.NaN;

  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new RoomApiError(
      401,
      "session_expired",
      "The room session has expired.",
    );
  }

  return tokenHash;
}

export async function loadRoomSnapshot(
  client: SupabaseClient,
  room: RoomRecord,
) {
  const { data: layerData, error: layerError } = await client
    .from("room_layers")
    .select("id,name,sort_order,visible,blend_mode,opacity")
    .eq("room_id", room.id)
    .order("sort_order", { ascending: true })
    .order("id", { ascending: true });

  if (layerError) {
    throw new RoomApiError(500, "database_error", layerError.message);
  }

  const layers = (layerData ?? []).map((row) => ({
    id: String(row.id),
    name: String(row.name),
    visible: row.visible !== false,
    blendMode: String(row.blend_mode ?? "normal"),
    opacity: Number(row.opacity ?? 100),
    pixels: {} as Record<string, string>,
  }));
  const layersById = new Map(layers.map((layer) => [layer.id, layer]));

  for (let offset = 0; ; offset += DATABASE_PAGE_SIZE) {
    const { data: pixelData, error: pixelError } = await client
      .from("room_pixels")
      .select("layer_id,x,y,color")
      .eq("room_id", room.id)
      .order("layer_id", { ascending: true })
      .order("y", { ascending: true })
      .order("x", { ascending: true })
      .range(offset, offset + DATABASE_PAGE_SIZE - 1);

    if (pixelError) {
      throw new RoomApiError(500, "database_error", pixelError.message);
    }

    const rows = pixelData ?? [];

    for (const row of rows) {
      const layer = layersById.get(String(row.layer_id));

      if (layer) {
        const index = Number(row.y) * room.canvas_size + Number(row.x);
        layer.pixels[String(index)] = String(row.color).toLowerCase();
      }
    }

    if (rows.length < DATABASE_PAGE_SIZE) {
      break;
    }
  }

  return {
    canvasSize: room.canvas_size,
    revision: room.revision,
    layers,
    activeLayerId: layers[0]?.id ?? "layer-1",
  };
}

export async function insertRoomLayers(
  client: SupabaseClient,
  roomId: string,
  canvasSize: CanvasSize,
  layers: PreparedRoomLayer[],
) {
  const layerRows = layers.map((layer, index) => ({
    room_id: roomId,
    id: layer.id,
    name: layer.name,
    sort_order: index,
    visible: layer.visible,
    blend_mode: layer.blendMode,
    opacity: layer.opacity,
  }));
  const { error: layerError } = await client
    .from("room_layers")
    .insert(layerRows);

  if (layerError) {
    throw new RoomApiError(500, "database_error", layerError.message);
  }

  const pixelRows = layers.flatMap((layer) =>
    Object.entries(layer.pixels).map(([indexKey, color]) => {
      const index = Number(indexKey);

      return {
        room_id: roomId,
        layer_id: layer.id,
        x: index % canvasSize,
        y: Math.floor(index / canvasSize),
        color,
      };
    }),
  );

  for (let offset = 0; offset < pixelRows.length; offset += 500) {
    const { error: pixelError } = await client
      .from("room_pixels")
      .insert(pixelRows.slice(offset, offset + 500));

    if (pixelError) {
      throw new RoomApiError(500, "database_error", pixelError.message);
    }
  }
}

export async function claimRoomParticipant(
  client: SupabaseClient,
  input: {
    roomId: string;
    participantId: string;
    tokenHash: string;
    displayName: string;
    userColor: string;
  },
) {
  const { data, error } = await client.rpc("claim_room_participant", {
    p_room_id: input.roomId,
    p_participant_id: input.participantId,
    p_session_token_hash: input.tokenHash,
    p_display_name: input.displayName,
    p_user_color: input.userColor,
  });

  if (error) {
    throw new RoomApiError(500, "database_error", error.message);
  }

  const status = String(data);

  if (status === "full") {
    throw new RoomApiError(
      409,
      "room_full",
      "This room already has 10 active participants.",
    );
  }

  if (status === "deleted") {
    throw new RoomApiError(410, "room_deleted", "This room has been deleted.");
  }

  if (status !== "joined") {
    throw new RoomApiError(404, "room_not_found", "The room was not found.");
  }
}

export function roomResponseHeaders() {
  return {
    "Cache-Control": "no-store",
  };
}

export function roomErrorResponse(error: unknown) {
  if (error instanceof RoomApiError) {
    return Response.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status, headers: roomResponseHeaders() },
    );
  }

  console.error("Unexpected room API error", error);

  return Response.json(
    {
      error: {
        code: "internal_error",
        message: "An unexpected server error occurred.",
      },
    },
    { status: 500, headers: roomResponseHeaders() },
  );
}
