# MVP Implementation Plan

This plan turns the agreed Pixel Art Room context into implementation steps. The current app already has a working client-side studio with drawing tools, Undo/Redo, local storage, Supabase Broadcast, and a fixed 32x32 canvas; the remaining work is mostly aligning the room model, persistence, and collaboration boundaries with the final MVP.

## Target MVP

- Login-free temporary rooms.
- Link-only rooms and password-protected rooms.
- Maximum 10 active participants per room.
- Rooms expire after one hour with no active participants.
- Everyone in a room has the same permissions.
- Canvas sizes: 16x16, 32x32, 64x64, 128x128, 256x256.
- Per-participant zoom, palette, selected tool, selected color, hover preview, and Undo/Redo history.
- Shared pixels, display names, user colors, and semi-transparent cursor positions.
- Drawing tools: pencil, transparent eraser, bucket, line, rectangle, circle, eyedropper.
- Last-write-wins when multiple participants draw the same pixel.
- PNG export with selectable scale.
- `.pixelroom` project file export/import, imported as a new room.

## Progress

Completed:

- Local canvas parity: transparent pixels, transparent eraser, eyedropper, selectable canvas size, zoom, and personal palette.
- Export/import parity: selectable PNG scale and `.pixelroom` project file export/import as a new room.

Remaining:

- Server-backed room lifecycle: login-free create/join, link-only and password rooms, full/deleted states, participant heartbeat, and cleanup.
- Final Realtime model: private channel secret after join, persisted pixel changes, editable user color, and color-only cursors across authorized participants.

## Current Gaps

- User color is derived from client ID and cannot be changed yet.
- Room creation/join is still only a local room key flow; there is no access mode, password validation, full-room state, deleted-room state, or server-backed room lifecycle yet.
- Realtime channels are still named by public room ID until the room API returns a private channel secret.
- Supabase schema currently assumes authenticated users, owners, members, roles, and shared palettes, which conflicts with the login-free MVP.

## Recommended Architecture

Use Next.js route handlers as the authoritative room API and Supabase as the database. The browser should not write room tables directly with the public anon key. Keep Supabase Realtime Broadcast/Presence for low-latency collaboration, but gate room entry through the API first.

Required environment variables:

```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=
ROOM_SECRET=
CLEANUP_SECRET=
```

`SUPABASE_SECRET_KEY`, `ROOM_SECRET`, and `CLEANUP_SECRET` must stay server-only.

## Data Model

Replace the current auth/owner-based schema with login-free room tables.

- `rooms`
  - `id` or `invite_code`
  - `channel_secret`: random secret used in the Realtime channel name after successful join
  - `access_mode`: `link` or `password`
  - `password_hash`: null for link-only rooms
  - `password_ciphertext`: encrypted room password for display inside joined password rooms
  - `canvas_size`: 16, 32, 64, 128, or 256
  - `created_at`, `updated_at`, `last_active_at`, `empty_since_at`, `deleted_at`

- `room_layers`
  - `room_id`
  - `id`: client-visible layer ID
  - `name`, `sort_order`, `visible`
  - `blend_mode`, `opacity`

- `room_pixels`
  - `room_id`
  - `layer_id`
  - `x`, `y`
  - `color`: hex color with optional alpha; no row means transparent
  - `updated_at`
  - Primary key: `(room_id, layer_id, x, y)`

- `room_participants`
  - `room_id`
  - `participant_id`: local browser ID
  - `session_token_hash`: validates API writes after join
  - `display_name`
  - `user_color`
  - `last_seen_at`, `expires_at`
  - Primary key: `(room_id, participant_id)`

Keep deleted room rows as tombstones with `deleted_at`, but purge child data and password material when the room expires. This lets the old URL show a deleted-room screen without preserving the artwork or password.

## API Routes

- `POST /api/rooms`
  - Creates a room.
  - Inputs: canvas size, access mode, optional password, optional imported project pixels, display name, user color, participant ID.
  - Returns: room ID, channel secret, participant session token, canvas size, initial pixels, room password if present.

- `POST /api/rooms/[roomId]/join`
  - Validates room existence, deletion, password, and capacity.
  - Upserts the participant if already known; otherwise rejects the 11th active participant.
  - Returns: channel secret, participant session token, canvas size, sparse pixels, current room status, room password if present.

- `POST /api/rooms/[roomId]/heartbeat`
  - Refreshes the participant `last_seen_at` and `expires_at`.
  - Updates room activity and empty-state timestamps.

- `PATCH /api/rooms/[roomId]/participants/me`
  - Updates display name or user color for the current participant.

- `POST /api/rooms/[roomId]/changes`
  - Applies a batch of pixel changes from a joined participant.
  - Upserts colored pixels and deletes rows for transparent pixels.
  - Uses last-write-wins by applying the latest accepted batch as current state.

- `POST /api/cleanup/rooms`
  - Protected by `CLEANUP_SECRET`.
  - Expires participants whose heartbeat timed out.
  - Marks rooms deleted when they have been empty for one hour.
  - Purges child data and password material for deleted rooms.

## Implementation Order

### 1. Stabilize Canvas Domain Types

- Replace fixed `BOARD_SIZE` / `PIXEL_COUNT` constants with a `CanvasSize` value carried by room state.
- Represent transparent pixels as `null` instead of a white hex color.
- Add helpers for `toIndex(size, x, y)`, `isInsideBoard(size, x, y)`, `createEmptyPixels(size)`, sparse pixel serialization, and project-file validation.
- Update all drawing algorithms to accept `canvasSize` explicitly.

Acceptance checks:

- Existing tools still work on 32x32.
- Empty cells are counted as transparent, not painted.
- `npm run lint` passes.

### 2. Finish Local Drawing Tools

- Add `eraser` and `eyedropper` to `ToolMode` and toolbar.
- Make eraser commit `null` pixels.
- Make eyedropper set the participant's selected color to the clicked pixel color, or transparent if the clicked cell is empty.
- Update hover preview and shape preview to handle transparent selection.
- Keep Undo/Redo behavior as personal history and preserve the current conflict guard.

Acceptance checks:

- Eraser makes PNG pixels transparent.
- Eyedropper can pick both a color and transparency.
- Undo/Redo still skips pixels changed by someone else.

### 3. Add Canvas Size and Zoom

- Add room creation controls for 16, 32, 64, 128, and 256.
- Store canvas size in room state and show it in the status bar.
- Add per-participant zoom controls that only affect CSS/display sizing.
- Put the canvas in a scrollable work area for 128 and 256 canvases.
- Keep pointer mapping based on canvas-relative coordinates so remote cursors align at any zoom.

Acceptance checks:

- Two tabs can use different zoom levels and still draw the same canvas cell.
- 256x256 remains usable without text overlap or layout shifting.

### 4. Make Palette Personal

- Remove palette broadcast events and palette data from snapshot sync.
- Store palette in localStorage as a participant/local preference, not as shared room state.
- Keep color add/delete/delete-mode behavior.
- Decide selected color locally only.

Acceptance checks:

- Adding/removing colors in one tab does not change another tab's palette.
- Drawing still syncs because only pixels are shared.

### 5. Add PNG and Project File Export/Import

- Replace hard-coded PNG scale with selectable scale, recommended options: 1x, 4x, 8x, 16x.
- Skip transparent pixels when drawing the export canvas.
- Add `.pixelroom` export with version, canvas size, and sparse colored pixels.
- Add `.pixelroom` import validation.
- Imported files create a new room; they never overwrite the current room.

Suggested `.pixelroom` shape:

```json
{
  "version": 1,
  "canvasSize": 64,
  "pixels": {
    "0": "#ff0000",
    "65": "#3b82f6"
  }
}
```

Acceptance checks:

- PNG scale changes output dimensions.
- Transparent cells remain transparent in PNG.
- Exported `.pixelroom` can be imported into a new room with the same artwork.

### 6. Implement Room API and Schema

- Replace `supabase/schema.sql` with the login-free tables above.
- Add a server Supabase client using `SUPABASE_SERVICE_ROLE_KEY` only in route handlers.
- Add password hashing and encryption helpers.
- Implement create, join, heartbeat, participant update, changes, and cleanup routes.
- Add room states for normal, password-required, full, deleted, and not-found.

Acceptance checks:

- Link-only rooms can be created and joined without password.
- Password rooms reject wrong passwords and show the password inside after successful join.
- 11th active participant is rejected.
- Deleted room URLs show a deleted message and new-room action.

### 7. Rework Realtime Sync

- Join Realtime channel by `channel_secret`, not by public room ID.
- Broadcast pixel batches after local commit and API acceptance, or optimistically with API reconciliation.
- Keep participant list and cursor positions in Presence/Broadcast.
- Remove participant names from canvas cursor rendering; render only semi-transparent user-color cursors.
- Add editable user color and broadcast/track updates.
- Send cursor leave/clear events or keep the existing timeout cleanup.

Acceptance checks:

- Password-protected room channels are not named by public room ID alone.
- Cursor appears in the correct cell at different zoom levels.
- Cursor rendering has no names on the canvas.
- User color can be changed and other participants see the new cursor color.

### 8. Room Expiry and Cleanup

- Heartbeat every 20 to 30 seconds while a participant is in a room.
- Treat participants as inactive after a short timeout, such as 60 seconds without heartbeat.
- When active count becomes zero, set `empty_since_at`.
- If `empty_since_at` is older than one hour, mark the room deleted and purge pixels, participants, and password material.
- Run cleanup opportunistically on create/join/heartbeat and through a scheduled job hitting `/api/cleanup/rooms`.

Acceptance checks:

- Rejoining within one hour resets the empty timer.
- Simulated expired rooms become deleted.
- Old URLs show deleted state, not a blank recreated room.

### 9. Polish and Verification

- Update README to match the login-free MVP, not the old owner/auth model.
- Verify desktop and mobile layouts, especially 256x256 with zoom.
- Run `npm run lint` and `npm run build`.
- Smoke-test with two browser tabs against Supabase Realtime.
- Smoke-test import/export, password room join, full room, deleted room, and personal palette behavior.

## Suggested Build Milestones

1. Local canvas parity: transparent pixels, eraser, eyedropper, size, zoom, personal palette.
2. Export/import parity: PNG scale and `.pixelroom` round trip.
3. Server room lifecycle: create/join/password/full/deleted/cleanup.
4. Realtime finalization: secure channel secret, pixel persistence, color-only cursors, editable user color.
5. End-to-end QA and README cleanup.

## Main Risks

- Password-protected rooms are not really protected if Realtime channel names are predictable. Use `channel_secret` returned only after successful join.
- Room expiry cannot rely only on browser unload events. Use heartbeat plus cleanup.
- A full 256x256 snapshot is large if stored as an array. Store sparse colored pixels and treat missing rows as transparent.
- Direct DB writes with the public Supabase anon key would be hard to secure without login. Keep room writes behind Next.js server routes.