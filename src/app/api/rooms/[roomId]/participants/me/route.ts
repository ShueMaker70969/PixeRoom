import {
  authorizeRoomSession,
  findRoomByInviteCode,
  getRoomServerClient,
  normalizeDisplayName,
  normalizeParticipantId,
  normalizeRoomId,
  normalizeSessionToken,
  normalizeUserColor,
  readRequestObject,
  RoomApiError,
  roomErrorResponse,
  roomResponseHeaders,
} from "@/lib/room-server";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ roomId: string }>;
};

export async function PATCH(request: Request, context: RouteContext) {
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

    const tokenHash = await authorizeRoomSession(
      client,
      room.id,
      participantId,
      sessionToken,
    );
    const updates: { display_name?: string; user_color?: string } = {};

    if (body.displayName !== undefined) {
      updates.display_name = normalizeDisplayName(
        body.displayName,
        participantId,
      );
    }

    if (body.userColor !== undefined) {
      updates.user_color = normalizeUserColor(body.userColor, participantId);
    }

    if (Object.keys(updates).length === 0) {
      throw new RoomApiError(
        400,
        "no_participant_changes",
        "No participant changes were provided.",
      );
    }

    const { data, error } = await client
      .from("room_participants")
      .update(updates)
      .eq("room_id", room.id)
      .eq("participant_id", participantId)
      .eq("session_token_hash", tokenHash)
      .select("display_name,user_color")
      .single();

    if (error || !data) {
      throw new RoomApiError(
        500,
        "database_error",
        error?.message ?? "The participant could not be updated.",
      );
    }

    return Response.json(
      {
        participant: {
          id: participantId,
          displayName: data.display_name,
          userColor: data.user_color,
        },
      },
      { headers: roomResponseHeaders() },
    );
  } catch (error) {
    return roomErrorResponse(error);
  }
}
