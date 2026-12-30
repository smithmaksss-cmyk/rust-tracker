// Вход по паролю.
import { Bad, saveSetting, sql } from "./db.ts";

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
const enc = new TextEncoder();
export const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const random = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));
export async function passHash(password: string, salt: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 210_000 }, key, 256));
}
export function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export async function newToken() {
  const token = random(32);
  await sql`insert into tracker.tokens (hash) values (${await sha(token)})`;
  return token;
}
export async function setPassword(password: string) {
  if (password.length < 10) throw new Bad("Пароль должен быть не короче 10 символов");
  const salt = random(16);
  await saveSetting("password", `${salt}:${await passHash(password, salt)}`);
  await sql`delete from tracker.tokens`;
}
export async function guard(ip: string) {
  const [f] = await sql`select count(*) filter (where ip = ${ip} and at > now() - interval '15 minutes')::int as mine,
    count(*) filter (where at > now() - interval '1 hour')::int as total from tracker.login_fails`;
  if (f.mine >= 8 || f.total >= 200) throw new Bad("Слишком много попыток. Подождите 15 минут", 429);
}
export const failed = (ip: string) => sql`insert into tracker.login_fails (ip) values (${ip})`;
