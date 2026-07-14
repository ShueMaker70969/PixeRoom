import {
  createParticipantSession,
  encryptRoomPassword,
  hashRoomPassword,
} from "@/lib/room-crypto";
import {
  claimRoomParticipant,
  getRoomServerClient,
  insertRoomLayers,
  loadRoomSnapshot,
  normalizeDisplayName,
  normalizeParticipantId,
  normalizePassword,
  normalizeUserColor,
  parseAccessMode,
  parseCanvasSize,
  parseRoomLayers,
  readRequestObject,
  roomErrorResponse,
  roomResponseHeaders,
  type RoomRecord,
} from "@/lib/room-server";

export const runtime = "nodejs";

const ROOM_SELECT =
  "id,invite_code,channel_secret,access_mode,password_hash,password_ciphertext,canvas_size,max_participants,revision,deleted_at";

export async function POST(request: Request) {
  let createdRoomId: string | null = null;

  try {
    const body = await readRequestObject(request);
    const participantId = normalizeParticipantId(body.participantId);
    const displayName = normalizeDisplayName(body.displayName, participantId);
    const userColor = normalizeUserColor(body.userColor, participantId);
    const canvasSize = parseCanvasSize(body.canvasSize);
    const accessMode = parseAccessMode(body.accessMode);
    const password = normalizePassword(
      body.password,
      accessMode === "password",
    );
    const layers = parseRoomLayers(body.layers, canvasSize);
    const session = createParticipantSession();
    const client = getRoomServerClient();
    const passwordHash =
      accessMode === "password" ? await hashRoomPassword(password) : null;
    const passwordCiphertext =
      accessMode === "password" ? encryptRoomPassword(password) : null;

    await client.rpc("cleanup_expired_rooms");

    const { data, error } = await client
      .from("rooms")
      .insert({
        access_mode: accessMode,
        password_hash: passwordHash,
        password_ciphertext: passwordCiphertext,
        canvas_size: canvasSize,
      })
      .select(ROOM_SELECT)
      .single();

    if (error || !data) {
      throw new Error(error?.message ?? "The room could not be created.");
    }

    const room = data as RoomRecord;
    createdRoomId = room.id;

    try {
      await insertRoomLayers(client, room.id, canvasSize, layers);
      await claimRoomParticipant(client, {
        roomId: room.id,
        participantId,
        tokenHash: session.tokenHash,
        displayName,
        userColor,
      });
    } catch (error) {
      await client.from("rooms").delete().eq("id", room.id);
      throw error;
    }

    return Response.json(
      {
        room: {
          id: room.invite_code,
          channelSecret: room.channel_secret,
          accessMode: room.access_mode,
          password: accessMode === "password" ? password : null,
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
      { status: 201, headers: roomResponseHeaders() },
    );
  } catch (error) {
    if (createdRoomId) {
      try {
        await getRoomServerClient().from("rooms").delete().eq("id", createdRoomId);
      } catch {
        // The cleanup job will remove an incomplete empty room.
      }
    }

    return roomErrorResponse(error);
  }
}
