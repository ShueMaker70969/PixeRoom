import { createHash, timingSafeEqual } from "node:crypto";
import {
  getRoomServerClient,
  RoomApiError,
  roomErrorResponse,
  roomResponseHeaders,
} from "@/lib/room-server";

export const runtime = "nodejs";

function secretsMatch(left: string, right: string) {
  const leftHash = createHash("sha256").update(left, "utf8").digest();
  const rightHash = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftHash, rightHash);
}

export async function POST(request: Request) {
  try {
    const expectedSecret = process.env.CLEANUP_SECRET;

    if (!expectedSecret || expectedSecret.length < 32) {
      throw new RoomApiError(
        500,
        "server_not_configured",
        "CLEANUP_SECRET must contain at least 32 characters.",
      );
    }

    const authorization = request.headers.get("authorization") ?? "";
    const suppliedSecret = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";

    if (!suppliedSecret || !secretsMatch(suppliedSecret, expectedSecret)) {
      throw new RoomApiError(
        401,
        "cleanup_unauthorized",
        "The cleanup request is not authorized.",
      );
    }

    const client = getRoomServerClient();
    const { data, error } = await client.rpc("cleanup_expired_rooms");

    if (error) {
      throw new RoomApiError(500, "database_error", error.message);
    }

    return Response.json(
      { ok: true, result: data },
      { headers: roomResponseHeaders() },
    );
  } catch (error) {
    return roomErrorResponse(error);
  }
}
