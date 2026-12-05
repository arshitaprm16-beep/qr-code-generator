// Deletes files uploaded for Email QR codes once they are 30 days old.
// A Supabase cron job (see ../../setup.sql) calls this every day.
import { createClient } from "npm:@supabase/supabase-js@2";

Deno.serve(async () => {
  // Supabase provides these to every Edge Function; the secret key never appears in this code.
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
    JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  const db = createClient(Deno.env.get("SUPABASE_URL")!, key);
  let deleted = 0;
  // old_email_files returns at most 1000 names at a time; 20 rounds covers 20,000 files a day.
  for (let round = 0; round < 20; round++) {
    const { data, error } = await db.rpc("old_email_files");
    if (error) return Response.json({ error: error.message }, { status: 500 });
    if (!data.length) break;
    const names = data.map((row: { name: string }) => row.name);
    const removed = await db.storage.from("email-files").remove(names);
    if (removed.error) return Response.json({ error: removed.error.message }, { status: 500 });
    deleted += names.length;
  }
  return Response.json({ deleted });
});
