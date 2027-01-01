// Общее: база, ошибки для сайта, мелкие функции, ключи входа.
import postgres from "npm:postgres@3.4.5";

export const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3, idle_timeout: 20 });

export class Bad extends Error { constructor(m: string, public code = 400) { super(m); } }
export type Args = Record<string, unknown>;
export const str = (v: unknown, max: number) => (typeof v === "string" ? v : "").replace(/\u0000/g, "").trim().slice(0, max);
export const num = (v: unknown) => (Number.isSafeInteger(Number(v)) ? Number(v) : 0);
export async function setting(k: string) { return (await sql`select v from tracker.settings where k = ${k}`)[0]?.v as string | undefined; }
export async function saveSetting(k: string, v: string) { await sql`insert into tracker.settings values (${k}, ${v}) on conflict (k) do update set v = excluded.v`; }

// ---------- Вход ----------
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
const enc = new TextEncoder();
export const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const random = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));
export function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export async function newToken(userId: string) {
  const token = random(32);
  await sql`insert into tracker.tokens (hash, user_id) values (${await sha(token)}, ${userId})`;
  return token;
}
export async function guard(ip: string) {
  const [f] = await sql`select count(*) filter (where ip = ${ip} and at > now() - interval '15 minutes')::int as mine,
    count(*) filter (where at > now() - interval '1 hour')::int as total from tracker.login_fails`;
  if (f.mine >= 8 || f.total >= 200) throw new Bad("Слишком много попыток. Подождите 15 минут", 429);
}
export const failed = (ip: string) => sql`insert into tracker.login_fails (ip) values (${ip})`;
