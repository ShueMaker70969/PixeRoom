import { hashParticipantSessionToken } from "@/lib/room-crypto";
import {
  findRoomByInviteCode,
  getRoomServerClient,
  normalizeParticipantId,
  normalizeRoomId,
  normalizeSessionToken,
  readRequestObject,
  RoomApiError,
  roomErrorResponse,
  roomResponseHeaders,
} from "@/lib/room-server";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ roomId: string }>;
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

    if (!room) {
      throw new RoomApiError(404, "room_not_found", "The room was not found.");
    }

    if (room.deleted_at) {
      throw new RoomApiError(410, "room_deleted", "This room has been deleted.");
    }

    const { data, error } = await client.rpc("touch_room_participant", {
      p_room_id: room.id,
      p_participant_id: participantId,
      p_session_token_hash: hashParticipantSessionToken(sessionToken),
    });

    if (error) {
      throw new RoomApiError(500, "database_error", error.message);
    }

    if (data !== true) {
      throw new RoomApiError(
        401,
        "session_expired",
        "The room session has expired.",
      );
    }

    return Response.json(
      { ok: true, expiresInSeconds: 75 },
      { headers: roomResponseHeaders() },
    );
  } catch (error) {
    return roomErrorResponse(error);
  }
}
