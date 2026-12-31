// История игрока на серверах: сеансы, серверы, ники. Хранится только для тех, кого добавили в трекер по Steam.
import { sql, str } from "./core.ts";
import { each } from "./steam.ts";

const API = "https://api.battlemetrics.com";
const MIN = 60_000, HOUR = 60 * MIN;
const BROKEN = 36 * HOUR; // серверы Rust перезапускаются каждый день, у источника более длинные сеансы ошибочны
const token = () => (Deno.env.get("BATTLEMETRICS_TOKEN") ?? "").trim();
export const hasLive = () => !!token();

class Refused extends Error { constructor(public status: number, m: string) { super(m); } }
let left = 300;
// deno-lint-ignore no-explicit-any
type Json = any;
async function get(path: string): Promise<Json> {
  const r = await fetch(path.startsWith("http") ? path : API + path, { headers: { authorization: `Bearer ${token()}` }, signal: AbortSignal.timeout(20_000) });
  left = Number(r.headers.get("x-rate-limit-remaining") ?? left);
  const t = await r.text();
  if (!r.ok) throw new Refused(r.status, t.slice(0, 300));
  return JSON.parse(t);
}
const trouble = (e: unknown) => (e instanceof Refused && [401, 402, 403].includes(e.status) ? "История серверов: нет доступа по подписке" : "История серверов временно не отвечает");

type Row = { p: string; v: string; s: string; e: string | null; n: string };
const rowsOf = (list: Json[], venue?: string): Row[] => list.filter((x) => x.type === "session" && x.relationships?.player?.data?.id && x.attributes?.start && (venue || x.relationships?.server?.data?.id))
  .map((x) => ({ p: x.relationships.player.data.id, v: venue ?? x.relationships.server.data.id, s: x.attributes.start, e: x.attributes.stop ?? null, n: str(x.attributes.name, 64) }));

async function save(list: Row[], now: Date) {
  const rows = list.filter((r) => (r.e ? Date.parse(r.e) : now.getTime()) - Date.parse(r.s) < BROKEN);
  if (!rows.length) return;
  const data = sql.json(rows);
  await sql`insert into tracker.visits (person, start, venue, stop, seen)
    select distinct on (p, s, v) p, s, v, e, ${now} from jsonb_to_recordset(${data}) as x(p bigint, v bigint, s timestamptz, e timestamptz) order by p, s, v, e nulls last
    on conflict (person, start, venue) do update set seen = excluded.seen, stop = excluded.stop`;
  await sql`insert into tracker.people (id, nick, first, last)
    select p, n, min(s), max(coalesce(e, ${now})) from jsonb_to_recordset(${data}) as x(p bigint, s timestamptz, e timestamptz, n text) where n <> '' group by p, n order by p, n
    on conflict (id, nick) do update set first = least(tracker.people.first, excluded.first), last = greatest(tracker.people.last, excluded.last)`;
}
const isRust = (s: Json) => s.type === "server" && s.relationships?.game?.data?.id === "rust";
async function saveVenues(list: Json[]) {
  const v = list.map((x) => ({ id: x.id, name: str(x.attributes?.name, 200), addr: x.attributes?.ip ? `${x.attributes.ip}:${x.attributes.port}` : "" }));
  if (v.length) await sql`insert into tracker.venues (id, name, addr) select distinct on (id) id, name, addr from jsonb_to_recordset(${sql.json(v)}) as x(id bigint, name text, addr text) order by id
    on conflict (id) do update set name = excluded.name, addr = excluded.addr where (tracker.venues.name, tracker.venues.addr) is distinct from (excluded.name, excluded.addr)`;
}
async function venueOf(addr: string): Promise<string | null> {
  const [known] = await sql`select id from tracker.venues where addr = ${addr} limit 1`;
  if (known) return known.id;
  const r = await get(`/servers?filter[game]=rust&filter[search]=${encodeURIComponent(`"${addr}"`)}&page[size]=5&fields[server]=name,ip,port`);
  const hit = r.data.find((s: Json) => `${s.attributes.ip}:${s.attributes.port}` === addr);
  if (!hit) return null;
  await saveVenues([hit]);
  return hit.id;
}

// ---------- Сеансы одного игрока на любых серверах ----------
async function sessionsOf(person: string, pages: number, size: number, now: Date) {
  let url: string | null = `/players/${person}/relationships/sessions?page[size]=${size}&include=server&fields[server]=name,ip,port`;
  for (let i = 0; url && i < pages; i++) {
    const r: Json = await get(url), rust = (r.included ?? []).filter(isRust), ids = new Set(rust.map((s: Json) => s.id));
    await saveVenues(rust);
    await save(rowsOf(r.data).filter((x) => ids.has(x.v)), now);
    url = r.links?.next?.startsWith(API + "/") ? r.links.next : null;
  }
  return !url;
}
// Вся история, какая есть. Делается один раз, когда игрока нашли
async function loadAll(person: string) {
  const now = new Date();
  if (!await sessionsOf(person, 150, 100, now)) console.warn("history is longer than 150 pages", person);
  await sql`delete from tracker.visits where person = ${person} and seen < ${now}`; // старое, чего у источника больше нет
  await sql`insert into tracker.person_info (id, at, data) values (${person}, ${now}, '{"full":true}') on conflict (id) do update set at = excluded.at, data = excluded.data`;
}
export const forget = async (person: string | null) => {
  if (person) for (const [t, c] of [["visits", "person"], ["people", "id"], ["person_info", "id"]]) await sql`delete from ${sql(`tracker.${t}`)} where ${sql(c)} = ${person}`;
};
// Каждые 2 минуты: только последние сеансы тех, кто в трекере
export async function liveCheck(problems: Set<string>, now: Date, only?: string) {
  if (!hasLive()) return;
  const due = await sql`select p.id, p.person, coalesce((i.data->>'full')::boolean, false) as full from tracker.players p left join tracker.person_info i on i.id = p.person
    where p.person is not null ${only ? sql`and p.id = ${only}` : sql``} and (p.visits_at is null or p.visits_at < ${new Date(now.getTime() - 0.8 * MIN)}) order by p.visits_at nulls first limit 150`;
  let whole = 2;
  await each([...due], 6, async (p) => {
    try {
      if (!p.full && whole-- > 0) await loadAll(p.person); else await sessionsOf(p.person, 1, 20, now);
      await sql`update tracker.players set visits_at = ${now} where id = ${p.id}`;
    } catch (e) { console.error(e); problems.add(trouble(e)); }
  });
}
// Кто сейчас на сервере, даже если в Steam он невидимка
export async function hereNow(now: Date) {
  const rows = await sql`select distinct on (v.person) v.person, n.addr, n.name from tracker.visits v join tracker.players p on p.person = v.person join tracker.venues n on n.id = v.venue
    where v.stop is null and v.seen > ${new Date(now.getTime() - 6 * MIN)} order by v.person, v.start desc`;
  return new Map(rows.map((r) => [String(r.person), { addr: String(r.addr), name: String(r.name) }]));
}

// ---------- Чья это история: ищем игрока серверов по его Steam ----------
export async function link(playerId: string, person: string, how: string) {
  const r = await sql`update tracker.players set person = ${person}, person_how = ${how}, person_not = null, visits_at = null where id = ${playerId}
    and not exists (select 1 from tracker.players where person = ${person} and id <> ${playerId}) returning id`;
  if (r.length) await loadAll(person).catch((e) => console.error(e));
  return r.length > 0;
}
const plain = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export type Guess = { id: string; nick: string; last: string; nicks: number; ok: number; seen: number; servers: string[] };
// Steam помнит, когда человек менял ники. Берём людей с таким же ником и смотрим, менялся ли их ник на серверах в те же дни
async function lookAlike(playerId: string): Promise<Guess[]> {
  const known = (await sql`select nick, first from tracker.nicks where player_id = ${playerId} order by first`).map((n, i, all) => ({ nick: plain(n.nick), raw: String(n.nick), from: n.first.getTime(), to: all[i + 1]?.first.getTime() ?? Infinity }));
  const [{ skip }] = await sql`select person_not as skip from tracker.players where id = ${playerId}`;
  const found = new Map<string, string>();
  for (const n of known.slice(-5).reverse()) {
    if (plain(n.raw).length < 2 || left < 40) continue;
    const r = await get(`/players?filter[search]=${encodeURIComponent(`"${n.raw.replaceAll('"', " ")}"`)}&page[size]=100`);
    r.data.filter((x: Json) => plain(x.attributes.name) === n.nick && x.id !== String(skip)).sort((a: Json, b: Json) => (a.attributes.updatedAt < b.attributes.updatedAt ? 1 : -1)).slice(0, 5).forEach((x: Json) => found.set(x.id, x.attributes.name));
  }
  const out: Guess[] = [];
  await each([...found].slice(0, 14), 5, async ([id, nick]) => {
    const r = await get(`/players/${id}/relationships/sessions?page[size]=100&include=server&fields[server]=name`), rust = new Map<string, string>(r.included.filter(isRust).map((s: Json) => [s.id, s.attributes.name]));
    const list = rowsOf(r.data).filter((x) => rust.has(x.v)), right = new Set<string>();
    let seen = 0, ok = 0;
    for (const x of list) {
      const t = Date.parse(x.s), n = known.find((k) => t >= k.from && t < k.to);
      if (!n) continue;
      seen++;
      if (plain(x.n) === n.nick) { ok++; right.add(n.nick); }
    }
    if (list.length) out.push({ id, nick, last: list[0].e ?? new Date().toISOString(), nicks: right.size, ok, seen, servers: [...new Set(list.map((x) => rust.get(x.v)!))].slice(0, 3) });
  });
  return out.sort((a, b) => b.nicks - a.nicks || b.ok - a.ok);
}
// Уверены, если в свои дни совпали хотя бы два разных ника и второго такого человека нет
const sure = ([a, b]: Guess[]) => !!a && a.nicks >= 2 && a.ok >= 5 && a.ok >= a.seen * 0.6 && (b?.nicks ?? 0) < a.nicks;
export async function findPerson(playerId: string): Promise<Guess[]> {
  if (!hasLive()) return [];
  await sql`update tracker.players set visits_at = now() where id = ${playerId} and person is null`;
  const list = await lookAlike(playerId);
  if (sure(list) && await link(playerId, list[0].id, "nicks")) return [];
  return list.slice(0, 6);
}

// Второй способ: Steam показал, на каком сервере человек. На этом сервере ищем того, кто зашёл тогда же под тем же ником.
// Если ник другой, сверяем только время входа и выхода, но требуем три совпадения. Списки с сервера не сохраняем
const onlineAt = async (venue: string) => rowsOf((await get(`/servers/${venue}?include=session&fields[server]=name`)).included ?? [], venue);
const between = async (venue: string, from: number, to: number) => rowsOf((await get(`/servers/${venue}/relationships/sessions?start=${new Date(from).toISOString()}&stop=${new Date(to).toISOString()}`)).data, venue);
export async function linkPlayers(problems: Set<string>, now: Date) {
  if (!hasLive()) return;
  const todo = await sql`select p.id, p.person_not, p.session_id, s.id as sid, s.place, s.start, s.last, p.created,
      (select array_agg(nick) from tracker.nicks where player_id = p.id) as nicks
    from tracker.players p join lateral (select * from tracker.sessions where player_id = p.id and place like '%:%' and not tried and last > now() - interval '7 days' order by last desc limit 2) s on true
    where p.person is null order by s.last desc limit 16`;
  const done = new Set<string>();
  for (const t of todo) {
    if (left < 40 || done.has(t.id)) continue;
    try {
      const venue = await venueOf(t.place), open = t.sid === t.session_id, start = t.start.getTime(), last = t.last.getTime();
      const sawStart = start > t.created.getTime() + 3 * MIN;
      let list: Row[] = [];
      if (venue) list = open ? await onlineAt(venue) : sawStart ? await between(venue, start - 4 * MIN, start + MIN) : [];
      list = list.filter((x) => x.p !== String(t.person_not));
      const near = (x: Row) => Date.parse(x.s) >= start - 4 * MIN && Date.parse(x.s) <= start + MIN;
      const gone = (x: Row) => !!x.e && Date.parse(x.e) >= last - MIN && Date.parse(x.e) <= last + 4.5 * MIN;
      const names = new Set((t.nicks ?? []).map(plain));
      let same = list.filter((x) => names.has(plain(x.n)));
      if (new Set(same.map((x) => x.p)).size > 1) same = same.filter((x) => (!sawStart || near(x)) && (open || gone(x)));
      const ids = [...new Set(same.map((x) => x.p))];
      if (ids.length === 1 && await link(t.id, ids[0], "nick")) { done.add(t.id); continue; }
      if (open) continue; // пока он на сервере, пробуем и дальше
      if (sawStart) for (const x of list.filter((x) => near(x) && gone(x))) await sql`insert into tracker.guesses values (${t.id}, ${x.p}, ${t.sid}) on conflict do nothing`;
      await sql`update tracker.sessions set tried = true where id = ${t.sid}`;
      const [a, b] = await sql`select person, count(*)::int as n from tracker.guesses where player_id = ${t.id} group by 1 order by 2 desc limit 2`;
      if (a && a.n >= 3 && a.n - (b?.n ?? 0) >= 2 && await link(t.id, a.person, "time")) done.add(t.id);
    } catch (e) { console.error(e); problems.add(trouble(e)); }
  }
  // Новые игроки, добавленные списком: ищем их историю по нескольку за проверку
  for (const p of await sql`select id from tracker.players where person is null and visits_at is null order by id limit 3`) {
    if (left < 60) break;
    try { await findPerson(p.id); } catch (e) { console.error(e); problems.add(trouble(e)); }
  }
}
