// Нажатия на сайте трекера для статистики SPQR. Здесь их не храним: узнаём человека по его входу и передаём пачку боту.
import postgres from "npm:postgres@3.4.5";

const BOT = "https://caevkajdjnblyrrhlvgp.supabase.co/functions/v1/telegram";
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, idle_timeout: 20 });
const headers = { "content-type": "application/json", "access-control-allow-origin": "https://smithmaksss-cmyk.github.io", "access-control-allow-headers": "content-type, x-token", "access-control-allow-methods": "POST", "access-control-max-age": "86400", "cache-control": "no-store", vary: "origin" };
const send = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((x) => x.toString(16).padStart(2, "0")).join("");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return send({ error: "Не найдено" }, 404);
  const raw = await req.text();
  let records: unknown;
  try { records = raw.length < 30_000 ? JSON.parse(raw).records : null; } catch { records = null; }
  if (!Array.isArray(records) || !records.length || records.length > 100) return send({ error: "Неверный запрос" }, 400);
  try {
    const [u] = await sql`select u.discord_id, u.owner from tracker.tokens t join tracker.users u on u.id = t.user_id where t.hash = ${await sha(req.headers.get("x-token") ?? "")} and u.off_since is null`;
    if (!u) return send({ error: "Войдите заново" }, 401);
    // Владельца не считаем, остальных проверит сам SPQR: согласие, админы, исключённые
    if (u.owner || !u.discord_id) return send({});
    const key = (await sql`select v from tracker.settings where k = 'bot_key'`)[0]?.v ?? "";
    const r = await fetch(BOT, { method: "POST", headers: { "content-type": "application/json", "x-tracker": String(key) }, body: JSON.stringify({ action: "usage", who: u.discord_id, records }), signal: AbortSignal.timeout(20_000) });
    await r.body?.cancel();
    if (!r.ok) throw new Error(`bot ${r.status}`);
    return send({});
  } catch (e) {
    console.error((e as Error)?.message ?? "error");
    return send({ error: "SPQR сейчас не отвечает" }, 502);
  }
});
