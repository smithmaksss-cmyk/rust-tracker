// События игроков: лента на сайте и сообщения в Telegram (отправка в people.ts).
import { sql } from "./core.ts";

export type Happened = { playerId: string; nick: string; kind: "join" | "leave" | "move" | "nick" | "ban"; text: string; was: string; at: Date };
type Watched = { id: string; nick: string; told: string | null };

export async function note(p: Watched, kind: Happened["kind"], text: string, was: string, at: Date): Promise<Happened> {
  await sql`insert into tracker.events (player_id, at, kind, text, was) values (${p.id}, ${at}, ${kind}, ${text}, ${was})`;
  return { playerId: p.id, nick: p.nick, kind, text, was, at };
}

// told: последнее место, о котором мы сообщили. null: игрока только что добавили, '' : не в игре
export async function presence(p: Watched, nick: string, here: { place: string; label: string } | null, now: Date, gapMs: number) {
  const out: Happened[] = [];
  if (p.told !== null && nick !== p.nick) out.push(await note(p, "nick", nick, p.nick, now));
  let told = p.told;
  if (here) {
    if (told === "") out.push(await note(p, "join", here.label, "", now));
    else if (told !== null && told !== here.place && here.place !== "rust") out.push(await note(p, "move", here.label, "", now));
    if (!(here.place === "rust" && told && told !== "rust")) told = here.place;
  } else if (told === null) told = "";
  else if (told !== "") {
    // короткий обрыв связи выходом не считаем
    const [s] = await sql`select label, last from tracker.sessions where player_id = ${p.id} and place <> 'hours' order by last desc limit 1`;
    if (!s || now.getTime() - s.last.getTime() > gapMs) { out.push(await note(p, "leave", s?.label ?? "", "", s?.last ?? now)); told = ""; }
  }
  if (told !== p.told) await sql`update tracker.players set told = ${told} where id = ${p.id}`;
  return out;
}
