import {
  createParticipantSession,
  decryptRoomPassword,
  verifyRoomPassword,
} from "@/lib/room-crypto";
import {
  claimRoomParticipant,
  findRoomByInviteCode,
  getRoomServerClient,
  loadRoomSnapshot,
  normalizeDisplayName,
  normalizeParticipantId,
  normalizePassword,
  normalizeRoomId,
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

export async function POST(request: Request, context: RouteContext) {
  try {
    const { roomId: rawRoomId } = await context.params;
    const inviteCode = normalizeRoomId(rawRoomId);
    const body = await readRequestObject(request);
    const participantId = normalizeParticipantId(body.participantId);
    const displayName = normalizeDisplayName(body.displayName, participantId);
    const userColor = normalizeUserColor(body.userColor, participantId);
    const client = getRoomServerClient();

    await client.rpc("cleanup_expired_rooms");

    const room = await findRoomByInviteCode(client, inviteCode);

    if (!room) {
      throw new RoomApiError(404, "room_not_found", "The room was not found.");
    }

    if (room.deleted_at) {
      throw new RoomApiError(410, "room_deleted", "This room has been deleted.");
    }

    let visiblePassword: string | null = null;

    if (room.access_mode === "password") {
      const password = normalizePassword(body.password, true);
      const passwordMatches =
        room.password_hash &&
        (await verifyRoomPassword(password, room.password_hash));

      if (!passwordMatches) {
        throw new RoomApiError(
          403,
          "wrong_password",
          "The room password is incorrect.",
        );
      }

      if (!room.password_ciphertext) {
        throw new RoomApiError(
          500,
          "password_unavailable",
          "The stored room password is unavailable.",
        );
      }

      visiblePassword = decryptRoomPassword(room.password_ciphertext);
    }

    const session = createParticipantSession();

    await claimRoomParticipant(client, {
      roomId: room.id,
      participantId,
      tokenHash: session.tokenHash,
      displayName,
      userColor,
    });

    return Response.json(
      {
        room: {
          id: room.invite_code,
          channelSecret: room.channel_secret,
          accessMode: room.access_mode,
          password: visiblePassword,
          maxParticipants: room.max_participants,
          snapshot: await loadRoomSnapshot(client, room),
        },
        participant: {
          id: participantId,
          displayName,
          userColor,
          sessionToken: session.token,
        },
      },
      { headers: roomResponseHeaders() },
    );
  } catch (error) {
    return roomErrorResponse(error);
  }
}
