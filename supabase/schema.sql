-- Run this once in the Supabase SQL editor (Dashboard > SQL Editor > New query).

create table if not exists public.codes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade default auth.uid(),
  title       text not null default '' check (char_length(title) <= 80),
  links       jsonb not null default '[]'::jsonb
              check (jsonb_typeof(links) = 'array' and jsonb_array_length(links) <= 20),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists codes_user_updated_idx on public.codes (user_id, updated_at desc);

alter table public.codes enable row level security;

-- Each person can only see and change their own saved codes.
create policy "own codes: select" on public.codes for select using (auth.uid() = user_id);
create policy "own codes: insert" on public.codes for insert with check (auth.uid() = user_id);
create policy "own codes: update" on public.codes for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own codes: delete" on public.codes for delete using (auth.uid() = user_id);

create or replace function public.touch_updated_at() returns trigger as $$
begin new.updated_at = now(); return new; end;
$$ language plpgsql;

drop trigger if exists codes_touch on public.codes;
create trigger codes_touch before update on public.codes
  for each row execute function public.touch_updated_at();
