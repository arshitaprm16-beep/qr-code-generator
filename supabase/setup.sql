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
-- 11 MB: the page allows 10 MB, and a password-locked file is a little bigger (application/octet-stream).
values ('email-files', 'email-files', true, 11534336, array[
  'application/octet-stream',
  'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'])
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The page may add files to this bucket only. No policy lets anyone list, replace or delete them.
drop policy if exists "Page can upload email files" on storage.objects;
create policy "Page can upload email files" on storage.objects
  for insert to anon
  with check (bucket_id = 'email-files');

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
