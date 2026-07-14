import {
  authorizeRoomSession,
  findRoomByInviteCode,
  getRoomServerClient,
  MAX_CHANGES_PER_REQUEST,
  normalizeParticipantId,
  normalizeRoomId,
  normalizeSessionToken,
  readRequestObject,
  RoomApiError,
  roomErrorResponse,
  roomResponseHeaders,
} from "@/lib/room-server";

export const runtime = "nodejs";

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

type RouteContext = {
  params: Promise<{ roomId: string }>;
};

type PreparedChange = {
  layerId: string;
  x: number;
  y: number;
  color: string | null;
};

export async function POST(request: Request, context: RouteContext) {
  try {
    const { roomId: rawRoomId } = await context.params;
    const inviteCode = normalizeRoomId(rawRoomId);
    const body = await readRequestObject(request);
    const participantId = normalizeParticipantId(body.participantId);
    const sessionToken = normalizeSessionToken(body.sessionToken);
    const client = getRoomServerClient();
    const room = await findRoomByInviteCode(client, inviteCode);

    if (!room || room.deleted_at) {
      throw new RoomApiError(
        room?.deleted_at ? 410 : 404,
        room?.deleted_at ? "room_deleted" : "room_not_found",
        room?.deleted_at ? "This room has been deleted." : "The room was not found.",
      );
    }

    await authorizeRoomSession(client, room.id, participantId, sessionToken);

    if (
      !Array.isArray(body.changes) ||
      body.changes.length === 0 ||
      body.changes.length > MAX_CHANGES_PER_REQUEST
    ) {
      throw new RoomApiError(
        400,
        "invalid_changes",
        "A change batch must contain between 1 and 10000 pixels.",
      );
    }

    const deduplicatedChanges = new Map<string, PreparedChange>();

    for (const item of body.changes) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new RoomApiError(400, "invalid_changes", "A pixel change is invalid.");
      }

      const change = item as Record<string, unknown>;
      const layerId =
        typeof change.layerId === "string" ? change.layerId.trim() : "";
      const x = change.x;
      const y = change.y;
      const rawColor = change.color;
      const color =
        typeof rawColor === "string" ? rawColor.trim().toLowerCase() : null;

      if (
        layerId.length < 1 ||
        layerId.length > 80 ||
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        Number(x) < 0 ||
        Number(y) < 0 ||
        Number(x) >= room.canvas_size ||
        Number(y) >= room.canvas_size ||
        (rawColor !== null && !HEX_COLOR_PATTERN.test(color ?? ""))
      ) {
        throw new RoomApiError(400, "invalid_changes", "A pixel change is invalid.");
      }

      const normalizedColor =
        color?.endsWith("ff") ? color.slice(0, 7) : color;
      const prepared = {
        layerId,
        x: Number(x),
        y: Number(y),
        color: normalizedColor,
      };
      deduplicatedChanges.set(layerId + ":" + x + ":" + y, prepared);
    }

    const changes = [...deduplicatedChanges.values()];
    const layerIds = [...new Set(changes.map((change) => change.layerId))];
    const { data: existingLayers, error: layerError } = await client
      .from("room_layers")
      .select("id")
      .eq("room_id", room.id)
      .in("id", layerIds);

    if (layerError) {
      throw new RoomApiError(500, "database_error", layerError.message);
    }

    if ((existingLayers ?? []).length !== layerIds.length) {
      throw new RoomApiError(
        400,
        "invalid_layer",
        "A changed layer does not exist in this room.",
      );
    }

    const changedAt = new Date().toISOString();
    const coloredRows = changes
      .filter((change) => change.color !== null)
      .map((change) => ({
        room_id: room.id,
        layer_id: change.layerId,
        x: change.x,
        y: change.y,
        color: change.color,
        updated_by: participantId,
        updated_at: changedAt,
      }));

    for (let offset = 0; offset < coloredRows.length; offset += 500) {
      const { error } = await client
        .from("room_pixels")
        .upsert(coloredRows.slice(offset, offset + 500), {
          onConflict: "room_id,layer_id,x,y",
        });

      if (error) {
        throw new RoomApiError(500, "database_error", error.message);
      }
    }

    const transparentChanges = changes.filter(
      (change) => change.color === null,
    );

    for (const layerId of layerIds) {
      const layerDeletes = transparentChanges.filter(
        (change) => change.layerId === layerId,
      );

      for (let offset = 0; offset < layerDeletes.length; offset += 50) {
        const filters = layerDeletes
          .slice(offset, offset + 50)
          .map((change) => `and(x.eq.${change.x},y.eq.${change.y})`)
          .join(",");
        const { error } = await client
          .from("room_pixels")
          .delete()
          .eq("room_id", room.id)
          .eq("layer_id", layerId)
          .or(filters);

        if (error) {
          throw new RoomApiError(500, "database_error", error.message);
        }
      }
    }

    const { error: roomUpdateError } = await client
      .from("rooms")
      .update({ last_active_at: changedAt })
      .eq("id", room.id)
      .is("deleted_at", null);

    if (roomUpdateError) {
      throw new RoomApiError(500, "database_error", roomUpdateError.message);
    }

    return Response.json(
      { ok: true, appliedChanges: changes.length, acceptedAt: changedAt },
      { headers: roomResponseHeaders() },
    );
  } catch (error) {
    return roomErrorResponse(error);
  }
}
