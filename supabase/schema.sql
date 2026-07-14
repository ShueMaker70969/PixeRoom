-- Login-free room schema for Shared Pixel Studio.
-- Run this file in the Supabase SQL Editor for a new/empty project.
-- Browser clients must not access these tables directly; Next.js route handlers
-- use the server-only Supabase secret key.

begin;

create extension if not exists pgcrypto;

do $migration$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'rooms'
      and column_name = 'owner_user_id'
  ) or to_regclass('public.room_members') is not null
    or to_regclass('public.pixel_ops') is not null then
    raise exception
      'Legacy authenticated-room schema detected. Stop here and migrate or reset that schema before applying the login-free schema.';
  end if;
end
$migration$;

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  invite_code text not null unique
    default ('room-' || encode(gen_random_bytes(8), 'hex')),
  channel_secret text unique
    default encode(gen_random_bytes(24), 'hex'),
  access_mode text not null default 'link'
    check (access_mode in ('link', 'password')),
  password_hash text,
  password_ciphertext text,
  canvas_size smallint not null
    check (canvas_size in (16, 32, 64, 128, 256)),
  max_participants smallint not null default 10
    check (max_participants = 10),
  revision bigint not null default 0
    check (revision >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_active_at timestamptz not null default now(),
  empty_since_at timestamptz,
  deleted_at timestamptz,
  constraint rooms_invite_code_format_check
    check (invite_code ~ '^room-[a-z0-9-]{6,64}$'),
  constraint rooms_channel_secret_check
    check (
      (deleted_at is null and channel_secret is not null and length(channel_secret) >= 32)
      or deleted_at is not null
    ),
  constraint rooms_password_fields_check
    check (
      deleted_at is not null
      or (
        access_mode = 'link'
        and password_hash is null
        and password_ciphertext is null
      )
      or (
        access_mode = 'password'
        and password_hash is not null
        and password_ciphertext is not null
      )
    )
);

create table if not exists public.room_layers (
  room_id uuid not null references public.rooms(id) on delete cascade,
  id text not null,
  name text not null,
  sort_order integer not null default 0
    check (sort_order >= 0),
  visible boolean not null default true,
  blend_mode text not null default 'normal',
  opacity smallint not null default 100
    check (opacity between 0 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (room_id, id),
  constraint room_layers_id_check
    check (length(id) between 1 and 80),
  constraint room_layers_name_check
    check (length(name) between 1 and 32),
  constraint room_layers_blend_mode_check
    check (blend_mode ~ '^[a-z][a-z0-9_-]{0,31}$')
);

create table if not exists public.room_pixels (
  room_id uuid not null,
  layer_id text not null,
  x smallint not null check (x >= 0 and x < 256),
  y smallint not null check (y >= 0 and y < 256),
  color text not null
    check (color ~ '^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$'),
  updated_by text,
  updated_at timestamptz not null default now(),
  primary key (room_id, layer_id, x, y),
  foreign key (room_id, layer_id)
    references public.room_layers(room_id, id)
    on delete cascade,
  constraint room_pixels_updated_by_check
    check (updated_by is null or length(updated_by) between 1 and 128)
);

create table if not exists public.room_participants (
  room_id uuid not null references public.rooms(id) on delete cascade,
  participant_id text not null,
  session_token_hash text not null,
  display_name text not null,
  user_color text not null,
  joined_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (room_id, participant_id),
  constraint room_participants_id_check
    check (length(participant_id) between 1 and 128),
  constraint room_participants_token_check
    check (length(session_token_hash) between 32 and 256),
  constraint room_participants_name_check
    check (length(display_name) between 1 and 32),
  constraint room_participants_color_check
    check (user_color ~ '^#[0-9a-fA-F]{6}$')
);

create index if not exists rooms_invite_code_active_idx
  on public.rooms (invite_code)
  where deleted_at is null;

create index if not exists rooms_cleanup_idx
  on public.rooms (empty_since_at)
  where deleted_at is null and empty_since_at is not null;

create index if not exists room_layers_order_idx
  on public.room_layers (room_id, sort_order, id);

create index if not exists room_participants_active_idx
  on public.room_participants (room_id, expires_at);

create index if not exists room_pixels_room_idx
  on public.room_pixels (room_id, layer_id);

create or replace function public.set_row_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
begin
  new.updated_at = now();
  return new;
end
$function$;

drop trigger if exists rooms_set_updated_at on public.rooms;
create trigger rooms_set_updated_at
before update on public.rooms
for each row execute function public.set_row_updated_at();

drop trigger if exists room_layers_set_updated_at on public.room_layers;
create trigger room_layers_set_updated_at
before update on public.room_layers
for each row execute function public.set_row_updated_at();

create or replace function public.validate_room_pixel_coordinates()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
declare
  room_canvas_size smallint;
begin
  select canvas_size
    into room_canvas_size
  from public.rooms
  where id = new.room_id
    and deleted_at is null;

  if room_canvas_size is null then
    raise exception 'Room does not exist or has been deleted';
  end if;

  if new.x >= room_canvas_size or new.y >= room_canvas_size then
    raise exception 'Pixel coordinate (%, %) exceeds %x% canvas',
      new.x, new.y, room_canvas_size, room_canvas_size;
  end if;

  return new;
end
$function$;

drop trigger if exists room_pixels_validate_coordinates on public.room_pixels;
create trigger room_pixels_validate_coordinates
before insert or update on public.room_pixels
for each row execute function public.validate_room_pixel_coordinates();

-- Atomically claims one of the room's ten participant slots.
-- The Next.js API must validate the room password before calling this function.
create or replace function public.claim_room_participant(
  p_room_id uuid,
  p_participant_id text,
  p_session_token_hash text,
  p_display_name text,
  p_user_color text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  target_room public.rooms%rowtype;
  active_count integer;
begin
  select *
    into target_room
  from public.rooms
  where id = p_room_id
  for update;

  if not found then
    return 'not_found';
  end if;

  if target_room.deleted_at is not null then
    return 'deleted';
  end if;

  delete from public.room_participants
  where room_id = p_room_id
    and expires_at <= now();

  if exists (
    select 1
    from public.room_participants
    where room_id = p_room_id
      and participant_id = p_participant_id
  ) then
    update public.room_participants
    set session_token_hash = p_session_token_hash,
        display_name = p_display_name,
        user_color = p_user_color,
        last_seen_at = now(),
        expires_at = now() + interval '75 seconds'
    where room_id = p_room_id
      and participant_id = p_participant_id;
  else
    select count(*)
      into active_count
    from public.room_participants
    where room_id = p_room_id
      and expires_at > now();

    if active_count >= target_room.max_participants then
      return 'full';
    end if;

    insert into public.room_participants (
      room_id,
      participant_id,
      session_token_hash,
      display_name,
      user_color,
      expires_at
    )
    values (
      p_room_id,
      p_participant_id,
      p_session_token_hash,
      p_display_name,
      p_user_color,
      now() + interval '75 seconds'
    );
  end if;

  update public.rooms
  set last_active_at = now(),
      empty_since_at = null
  where id = p_room_id;

  return 'joined';
end
$function$;

create or replace function public.touch_room_participant(
  p_room_id uuid,
  p_participant_id text,
  p_session_token_hash text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  touched_count integer;
begin
  update public.room_participants
  set last_seen_at = now(),
      expires_at = now() + interval '75 seconds'
  where room_id = p_room_id
    and participant_id = p_participant_id
    and session_token_hash = p_session_token_hash;

  get diagnostics touched_count = row_count;

  if touched_count = 0 then
    return false;
  end if;

  update public.rooms
  set last_active_at = now(),
      empty_since_at = null
  where id = p_room_id
    and deleted_at is null;

  return found;
end
$function$;

create or replace function public.cleanup_expired_rooms(
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  expired_participant_count integer := 0;
  deleted_room_count integer := 0;
  expired_room_id uuid;
begin
  update public.rooms as room
  set empty_since_at = coalesce(
    room.empty_since_at,
    (
      select max(participant.expires_at)
      from public.room_participants as participant
      where participant.room_id = room.id
    ),
    room.last_active_at
  )
  where room.deleted_at is null
    and not exists (
      select 1
      from public.room_participants as participant
      where participant.room_id = room.id
        and participant.expires_at > p_now
    );

  delete from public.room_participants
  where expires_at <= p_now;

  get diagnostics expired_participant_count = row_count;

  update public.rooms as room
  set empty_since_at = null
  where room.deleted_at is null
    and room.empty_since_at is not null
    and exists (
      select 1
      from public.room_participants as participant
      where participant.room_id = room.id
        and participant.expires_at > p_now
    );

  for expired_room_id in
    select room.id
    from public.rooms as room
    where room.deleted_at is null
      and room.empty_since_at <= p_now - interval '1 hour'
    for update skip locked
  loop
    delete from public.room_participants
    where room_id = expired_room_id;

    delete from public.room_layers
    where room_id = expired_room_id;

    update public.rooms
    set channel_secret = null,
        password_hash = null,
        password_ciphertext = null,
        deleted_at = p_now,
        updated_at = p_now
    where id = expired_room_id;

    deleted_room_count := deleted_room_count + 1;
  end loop;

  return jsonb_build_object(
    'expiredParticipants', expired_participant_count,
    'deletedRooms', deleted_room_count
  );
end
$function$;

alter table public.rooms enable row level security;
alter table public.room_layers enable row level security;
alter table public.room_pixels enable row level security;
alter table public.room_participants enable row level security;

-- No RLS policies are intentionally created. Public browser keys cannot read or
-- write room data. Only server-side route handlers use the secret/service role.
revoke all on table public.rooms from anon, authenticated;
revoke all on table public.room_layers from anon, authenticated;
revoke all on table public.room_pixels from anon, authenticated;
revoke all on table public.room_participants from anon, authenticated;

revoke execute on function public.claim_room_participant(uuid, text, text, text, text)
  from public, anon, authenticated;
revoke execute on function public.touch_room_participant(uuid, text, text)
  from public, anon, authenticated;
revoke execute on function public.cleanup_expired_rooms(timestamptz)
  from public, anon, authenticated;

grant all on table public.rooms to service_role;
grant all on table public.room_layers to service_role;
grant all on table public.room_pixels to service_role;
grant all on table public.room_participants to service_role;
grant execute on function public.claim_room_participant(uuid, text, text, text, text)
  to service_role;
grant execute on function public.touch_room_participant(uuid, text, text)
  to service_role;
grant execute on function public.cleanup_expired_rooms(timestamptz)
  to service_role;

comment on table public.rooms is
  'Login-free temporary pixel art rooms; deleted rows remain as URL tombstones.';
comment on table public.room_layers is
  'Shared layer metadata. Pixel data is stored sparsely in room_pixels.';
comment on table public.room_pixels is
  'Sparse non-transparent layer pixels. Missing rows are transparent.';
comment on table public.room_participants is
  'Short-lived anonymous participant sessions refreshed by heartbeat.';
comment on column public.room_layers.opacity is
  'Layer opacity from 0 (transparent) to 100 (opaque).';

commit;
