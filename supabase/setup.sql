-- Creates the history of generated links. Run once in Supabase: SQL Editor > New query > Run.

create table if not exists public.qr_links (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  url        text not null check (char_length(url) between 1 and 3000),
  color      text check (color ~ '^#[0-9a-f]{6}$'),
  has_logo   boolean not null default false
);

-- Row Level Security: with it on, the public key can do only what a policy allows.
alter table public.qr_links enable row level security;

-- The page may add links. There is no policy for reading, changing or deleting,
-- so only you can see the history, in the Supabase dashboard (Table Editor > qr_links).
drop policy if exists "Page can add links" on public.qr_links;
create policy "Page can add links" on public.qr_links
  for insert to anon
  with check (true);

grant insert on public.qr_links to anon;
