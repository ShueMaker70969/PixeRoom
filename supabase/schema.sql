-- Supabase schema for persisted rooms and pixel operation history.
-- Realtime Broadcast works without these tables. Add this when you are ready
-- to persist rooms, snapshots, and access control beyond the local MVP.

create extension if not exists pgcrypto;

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  invite_code text not null unique default encode(gen_random_bytes(8), 'hex'),
  owner_user_id uuid references auth.users(id) on delete set null,
  name text not null default 'Untitled room',
  password_hash text,
  width integer not null default 32 check (width between 8 and 128),
  height integer not null default 32 check (height between 8 and 128),
  palette jsonb not null default '[]'::jsonb,
  current_snapshot jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.room_members (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'editor' check (role in ('owner', 'editor', 'viewer')),
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create table if not exists public.pixel_ops (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  x integer not null check (x >= 0),
  y integer not null check (y >= 0),
  color text not null,
  sequence bigint,
  created_at timestamptz not null default now()
);

create index if not exists pixel_ops_room_created_idx
  on public.pixel_ops (room_id, created_at desc);

alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.pixel_ops enable row level security;

create policy "members can read rooms"
  on public.rooms for select
  using (
    owner_user_id = auth.uid()
    or exists (
      select 1 from public.room_members
      where room_members.room_id = rooms.id
        and room_members.user_id = auth.uid()
    )
  );

create policy "authenticated users can create rooms"
  on public.rooms for insert
  with check (auth.uid() is not null and owner_user_id = auth.uid());

create policy "members can read membership"
  on public.room_members for select
  using (user_id = auth.uid());

create policy "owners can manage members"
  on public.room_members for all
  using (
    exists (
      select 1 from public.room_members owners
      where owners.room_id = room_members.room_id
        and owners.user_id = auth.uid()
        and owners.role = 'owner'
    )
  )
  with check (
    exists (
      select 1 from public.room_members owners
      where owners.room_id = room_members.room_id
        and owners.user_id = auth.uid()
        and owners.role = 'owner'
    )
  );

create policy "members can read pixel ops"
  on public.pixel_ops for select
  using (
    exists (
      select 1 from public.room_members
      where room_members.room_id = pixel_ops.room_id
        and room_members.user_id = auth.uid()
    )
  );

create policy "editors can add pixel ops"
  on public.pixel_ops for insert
  with check (
    exists (
      select 1 from public.room_members
      where room_members.room_id = pixel_ops.room_id
        and room_members.user_id = auth.uid()
        and room_members.role in ('owner', 'editor')
    )
  );
