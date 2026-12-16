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

-- File uploads for the Email QR type. Files are public so the person who gets the email can
-- open them, but only through their long random link: nobody can list, change or delete them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('email-files', 'email-files', true, 10485760, array[
  'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'])
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Upload protection: the whole site may add at most 100 files a day, and stops taking files while
-- the bucket holds 800 MB (the free plan has 1 GB). The page also allows 5 uploads a day per browser.
create or replace function public.upload_allowed()
returns boolean language sql stable security definer set search_path = '' as $$
  select (select count(*) from storage.objects
          where bucket_id = 'email-files' and created_at > now() - interval '1 day') < 100
     and (select coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects
          where bucket_id = 'email-files') < 800 * 1024 * 1024
$$;
revoke execute on function public.upload_allowed() from public;
grant execute on function public.upload_allowed() to anon;

-- The page may add files to this bucket only, within the limits above. No policy lets anyone list,
-- replace or delete them.
drop policy if exists "Page can upload email files" on storage.objects;
create policy "Page can upload email files" on storage.objects
  for insert to anon
  with check (bucket_id = 'email-files' and public.upload_allowed());

-- Visitor count: one row per visit, holding only its time. The page may add rows; only the owner,
-- signed in on the private history page, may read them.
create table if not exists public.site_visits (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now()
);
alter table public.site_visits enable row level security;
drop policy if exists "Page can count visits" on public.site_visits;
create policy "Page can count visits" on public.site_visits
  for insert to anon
  with check (true);
grant insert on public.site_visits to anon;
grant select on public.site_visits to authenticated;

-- Only the owner can read the saved links and visit counts, on the private history page. Replace
-- OWNER-USER-ID with the owner's id from Authentication > Users before running these two.
drop policy if exists "Owner can read links" on public.qr_links;
create policy "Owner can read links" on public.qr_links
  for select to authenticated
  using (auth.uid() = 'OWNER-USER-ID'::uuid);
drop policy if exists "Owner can read visits" on public.site_visits;
create policy "Owner can read visits" on public.site_visits
  for select to authenticated
  using (auth.uid() = 'OWNER-USER-ID'::uuid);

-- Auto-delete: uploaded files are removed 30 days after upload. Every day at 03:00 UTC a cron job
-- calls the Edge Function delete-old-files (supabase/functions/delete-old-files/index.ts), which
-- asks this function for old file names and deletes them through Storage. Only the Edge Function's
-- service role can call it. The Edge Function runs with "Verify JWT" off; calling it only removes
-- files that are already older than 30 days.
create or replace function public.old_email_files()
returns table (name text) language sql security definer set search_path = '' as $$
  select o.name from storage.objects o
  where o.bucket_id = 'email-files' and o.created_at < now() - interval '30 days'
  limit 1000
$$;
revoke execute on function public.old_email_files() from public, anon, authenticated;
grant execute on function public.old_email_files() to service_role;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.schedule('delete-old-email-files', '0 3 * * *',
  $job$ select net.http_post(url := 'https://qapgesahxcabqvfwxlct.supabase.co/functions/v1/delete-old-files',
                             body := '{}'::jsonb) $job$);
