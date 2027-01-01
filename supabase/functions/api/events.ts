// События игроков: лента на сайте и сообщения в Telegram (отправка в letters.ts).
import { sql } from "./core.ts";

type Kind = "launch" | "queue" | "join" | "leave" | "move" | "nick" | "ban";
export const KINDS: string[] = ["launch", "queue", "join", "leave", "move", "nick", "ban"];
export const html = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
export const LINE: Record<Kind, (text: string) => string> = {
  launch: () => "запустил Rust",
  queue: () => "стоит в очереди на сервер",
  join: (t) => (t ? `зашёл на сервер: ${html(t)}` : "зашёл в Rust, сервер скрыт"),
  leave: (t) => (t ? `вышел с сервера: ${html(t)}` : "вышел из Rust"),
  move: (t) => `сменил сервер: ${html(t)}`,
  nick: (t) => `сменил ник, теперь ${html(t)}`,
  ban: () => "получил бан",
};
export const MARK: Record<Kind, string> = { launch: "🎮", queue: "⏳", join: "🟢", leave: "⚪️", move: "🔵", nick: "✏️", ban: "⛔️" };
export type Happened = { playerId: string; nick: string; kind: Kind; text: string; was: string; at: Date };
type Watched = { id: string; nick: string; told: string | null };

export async function note(p: Watched, kind: Happened["kind"], text: string, was: string, at: Date): Promise<Happened> {
  await sql`insert into tracker.events (player_id, at, kind, text, was) values (${p.id}, ${at}, ${kind}, ${text}, ${was})`;
  return { playerId: p.id, nick: p.nick, kind, text, was, at };
}
// Запуск и очередь: статус Steam иногда мигает, поэтому об одном и том же не чаще раза в 3 минуты
export async function once(playerId: string, nick: string, kind: "launch" | "queue", at: Date): Promise<Happened[]> {
  const r = await sql`insert into tracker.events (player_id, at, kind) select ${playerId}, ${at}, ${kind} where not exists (select 1 from tracker.events where player_id = ${playerId} and kind = ${kind} and at > now() - interval '3 minutes') returning 1`;
  return r.length ? [{ playerId, nick, kind, text: "", was: "", at }] : [];
}

// told: место, о котором мы сообщили последним. null: игрока только что добавили, '': не на сервере, 'rust': сервер скрыт.
// Проверки могут идти внахлёст: сообщает та, что первой сменила told
export async function tell(p: Watched, nick: string, place: string, label: () => Promise<string>, at: Date): Promise<Happened[]> {
  const out: Happened[] = [];
  if (p.told !== null && nick !== p.nick && !(await sql`select 1 from tracker.events where player_id = ${p.id} and kind = 'nick' and text = ${nick} and at > now() - interval '1 minute'`).length) out.push(await note(p, "nick", nick, p.nick, new Date()));
  if (place === p.told) return out;
  const mine = await sql`update tracker.players set told = ${place} where id = ${p.id} and told is not distinct from ${p.told} returning 1`;
  if (!mine.length || p.told === null) return out;
  if (!place) {
    const [s] = await sql`select label from tracker.sessions where player_id = ${p.id} and place = ${p.told} order by last desc limit 1`;
    out.push(await note(p, "leave", s?.label ?? "", "", at));
  } else out.push(await note(p, p.told === "" || p.told === "rust" ? "join" : "move", await label(), "", at));
  return out;
}
