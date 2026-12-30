-- ShalaGrid: School Timetable Generator (Phase 1 MVP)
-- Run in Supabase SQL Editor to enable optional Cloud Save & Local Draft Migration

create extension if not exists "pgcrypto";

create table if not exists public.timetables (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  local_id text,
  name text not null,
  school_name text not null default '',
  academic_year text not null default '2026-27',
  board_preset text not null default 'CBSE' check (board_preset in ('CBSE', 'ICSE', 'STATE')),
  schema_version integer not null default 1,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_timetables_user_updated
  on public.timetables (user_id, updated_at desc);

create unique index if not exists idx_timetables_user_local_id
  on public.timetables (user_id, local_id)
  where local_id is not null;

-- Automatic updated_at trigger
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_timetables_updated_at on public.timetables;
create trigger set_timetables_updated_at
  before update on public.timetables
  for each row
  execute function public.handle_updated_at();

-- Row Level Security: each signed-in user can only access their own timetables
alter table public.timetables enable row level security;

drop policy if exists "Users can view their own timetables" on public.timetables;
create policy "Users can view their own timetables"
  on public.timetables for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert their own timetables" on public.timetables;
create policy "Users can insert their own timetables"
  on public.timetables for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own timetables" on public.timetables;
create policy "Users can update their own timetables"
  on public.timetables for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own timetables" on public.timetables;
create policy "Users can delete their own timetables"
  on public.timetables for delete
  using (auth.uid() = user_id);
