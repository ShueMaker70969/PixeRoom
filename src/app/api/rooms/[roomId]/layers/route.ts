import {
  authorizeRoomSession,
  findRoomByInviteCode,
  getRoomServerClient,
  normalizeParticipantId,
  normalizeRoomId,
  normalizeSessionToken,
  parseCanvasSize,
  parseRoomLayers,
  readRequestObject,
  RoomApiError,
  roomErrorResponse,
  roomResponseHeaders,
} from "@/lib/room-server";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ roomId: string }>;
};

export async function PUT(request: Request, context: RouteContext) {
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

    if (!Array.isArray(body.layers)) {
      throw new RoomApiError(400, "invalid_layers", "Room layers are required.");
    }

    const metadataInput = body.layers.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return item;
      }

      return { ...(item as Record<string, unknown>), pixels: {} };
    });
    const layers = parseRoomLayers(metadataInput, parseCanvasSize(room.canvas_size));
    const layerRows = layers.map((layer, index) => ({
      room_id: room.id,
      id: layer.id,
      name: layer.name,
      sort_order: index,
      visible: layer.visible,
      blend_mode: layer.blendMode,
      opacity: layer.opacity,
    }));
    const { data: currentLayers, error: currentLayersError } = await client
      .from("room_layers")
      .select("id")
      .eq("room_id", room.id);

    if (currentLayersError) {
      throw new RoomApiError(
        500,
        "database_error",
        currentLayersError.message,
      );
    }

    const nextIds = new Set(layers.map((layer) => layer.id));
    const deletedIds = (currentLayers ?? [])
      .map((layer) => String(layer.id))
      .filter((layerId) => !nextIds.has(layerId));

    const { error: upsertError } = await client
      .from("room_layers")
      .upsert(layerRows, { onConflict: "room_id,id" });

    if (upsertError) {
      throw new RoomApiError(500, "database_error", upsertError.message);
    }

    if (deletedIds.length > 0) {
      const { error: deleteError } = await client
        .from("room_layers")
        .delete()
        .eq("room_id", room.id)
        .in("id", deletedIds);

      if (deleteError) {
        throw new RoomApiError(500, "database_error", deleteError.message);
      }
    }

    const changedAt = new Date().toISOString();
    const { error: roomUpdateError } = await client
      .from("rooms")
      .update({ last_active_at: changedAt })
      .eq("id", room.id)
      .is("deleted_at", null);

    if (roomUpdateError) {
      throw new RoomApiError(500, "database_error", roomUpdateError.message);
    }

    return Response.json(
      {
        ok: true,
        layers: layers.map((layer) => ({
          id: layer.id,
          name: layer.name,
          visible: layer.visible,
          blendMode: layer.blendMode,
          opacity: layer.opacity,
        })),
        acceptedAt: changedAt,
      },
      { headers: roomResponseHeaders() },
    );
  } catch (error) {
    return roomErrorResponse(error);
  }
}
