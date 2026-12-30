// Общее: база, ошибки для сайта, мелкие функции.
import postgres from "npm:postgres@3.4.5";

export const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3, idle_timeout: 20 });

export class Bad extends Error { constructor(m: string, public code = 400) { super(m); } }
export type Args = Record<string, unknown>;
export const str = (v: unknown, max: number) => (typeof v === "string" ? v : "").replace(/\u0000/g, "").trim().slice(0, max);
export const num = (v: unknown) => (Number.isSafeInteger(Number(v)) ? Number(v) : 0);
export async function setting(k: string) { return (await sql`select v from tracker.settings where k = ${k}`)[0]?.v as string | undefined; }
export async function saveSetting(k: string, v: string) { await sql`insert into tracker.settings values (${k}, ${v}) on conflict (k) do update set v = excluded.v`; }
