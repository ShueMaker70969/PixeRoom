# Supabase setup

This directory contains the database schema for the login-free room API.

## Apply the schema

Use a new or empty Supabase project for the first application.

1. Open the Supabase Dashboard and select this project.
2. Open **SQL Editor**.
3. Select **New query**.
4. Open `supabase/schema.sql` in this repository and copy all of it.
5. Paste it into the query and select **Run**.
6. Open **Table Editor** and confirm these tables exist:
   - `rooms`
   - `room_layers`
   - `room_pixels`
   - `room_participants`

The script runs inside a transaction. If it detects the old authenticated-user
schema, it stops without replacing that schema. Do not delete existing remote
data to work around that message; migrate it deliberately instead.

## Security model

The browser publishable/anon key has no access to the four room tables. Row
Level Security is enabled without public policies. Room reads and writes will
go through Next.js route handlers using a server-only key.

Before implementing those API routes, add this value to `.env.local`:

```env
SUPABASE_SECRET_KEY=your-secret-key
```

Obtain it from the project's API Keys settings. Never prefix it with
`NEXT_PUBLIC_`, commit it to Git, or paste it into chat.

## Lifecycle encoded in the schema

- Rooms support link-only and password access.
- Canvas sizes are limited to 16, 32, 64, 128, or 256.
- The participant limit is fixed at 10.
- Participant leases expire 75 seconds after the last heartbeat.
- A room becomes eligible for deletion after being empty for one hour.
- Cleanup keeps the room row as a tombstone but removes layers, pixels,
  participants, the password material, and the Realtime channel secret.
- Pixels are stored sparsely per layer; a missing pixel row is transparent.
- Colors support `#rrggbb` and `#rrggbbaa`.

The schema creates server-only functions for atomic participant admission,
heartbeat renewal, and room cleanup. The Next.js room API will call these in
the next implementation step.
