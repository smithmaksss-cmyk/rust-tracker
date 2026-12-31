// История серверов: кто сейчас на сервере, прошлые сеансы, связь игрока на сервере с его Steam.
import { saveSetting, setting, sql, str } from "./core.ts";
import { each } from "./steam.ts";

const API = "https://api.battlemetrics.com";
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const DEPTH = 88 * DAY; // глубже источник историю сервера не отдаёт
const ROOM = 300 * 1024 * 1024; // бесплатная база вмещает 500 МБ, оставляем запас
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

// Проверка и загрузка прошлого пишут в одни таблицы. Если база остановила одну из них из-за взаимной блокировки, повторяем
async function again<T>(write: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) try { return await write(); } catch (e) { if ((e as { code?: string }).code !== "40P01" || i >= 3) throw e; }
}
// live: список тех, кто прямо сейчас на сервере, ему верим больше, чем записанному раньше выходу
async function save(rows: Row[], now: Date, live = false) {
  if (!rows.length) return;
  const data = sql.json(rows);
  await again(async () => await sql`insert into tracker.visits (person, start, venue, stop, seen)
    select distinct on (p, s, v) p, s, v, e, ${now} from jsonb_to_recordset(${data}) as x(p bigint, v bigint, s timestamptz, e timestamptz) order by p, s, v, e nulls last
    on conflict (person, start, venue) do update set seen = excluded.seen, stop = ${live ? sql`null` : sql`coalesce(excluded.stop, tracker.visits.stop)`}
    where tracker.visits.stop is null or tracker.visits.stop is distinct from excluded.stop`);
  await again(async () => await sql`insert into tracker.people (id, nick, first, last)
    select p, n, min(s), max(coalesce(e, ${now})) from jsonb_to_recordset(${data}) as x(p bigint, s timestamptz, e timestamptz, n text) where n <> '' group by p, n order by p, n
    on conflict (id, nick) do update set first = least(tracker.people.first, excluded.first), last = greatest(tracker.people.last, excluded.last)
    where excluded.last > tracker.people.last + interval '30 minutes' or excluded.first < tracker.people.first`);
}
async function saveVenues(list: Json[]) {
  const v = list.filter((x) => x.type === "server").map((x) => ({ id: x.id, name: str(x.attributes?.name, 200), addr: x.attributes?.ip ? `${x.attributes.ip}:${x.attributes.port}` : "" }));
  if (v.length) await sql`insert into tracker.venues (id, name, addr) select distinct on (id) id, name, addr from jsonb_to_recordset(${sql.json(v)}) as x(id bigint, name text, addr text)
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
const onlineAt = async (venue: string) => rowsOf((await get(`/servers/${venue}?include=session&fields[server]=name,ip,port`)).included ?? [], venue);
const between = async (venue: string, from: number, to: number) => rowsOf((await get(`/servers/${venue}/relationships/sessions?start=${new Date(from).toISOString()}&stop=${new Date(to).toISOString()}`)).data, venue);

// ---------- Каждые 2 минуты: онлайн серверов и свежие сеансы связанных игроков ----------
export async function liveCheck(problems: Set<string>, now: Date) {
  if (!hasLive()) return;
  for (const s of await sql`select id, ip, port, venue from tracker.servers where ip is not null order by id`) {
    try {
      if (!s.venue) {
        s.venue = await venueOf(`${s.ip}:${s.port}`);
        if (!s.venue) continue;
        await sql`update tracker.servers set venue = ${s.venue} where id = ${s.id}`;
      }
      await save(await onlineAt(s.venue), now, true);
      // Кого в списке больше нет, тот вышел. После перерыва в проверках точное время добавит historyJob
      await again(async () => await sql`update tracker.visits set stop = case when ${now}::timestamptz - seen > interval '6 minutes' then seen else ${now}::timestamptz end where venue = ${s.venue} and stop is null and seen < ${now}`);
      await sql`update tracker.venues set checked = ${now} where id = ${s.venue}`;
    } catch (e) { console.error(e); problems.add(trouble(e)); }
  }
  const due = await sql`select id, person from tracker.players where person is not null and (visits_at is null or visits_at < ${new Date(now.getTime() - 3.5 * MIN)}) order by visits_at nulls first limit 40`;
  await each([...due], 5, async (p) => {
    try { await sessionsOf(p.person, 1, 20, now); await sql`update tracker.players set visits_at = ${now} where id = ${p.id}`; } catch (e) { console.error(e); problems.add(trouble(e)); }
  });
}
// Кто из связанных игроков сейчас на сервере, даже если в Steam он невидимка
export async function hereNow(now: Date) {
  const rows = await sql`select distinct on (v.person) v.person, n.addr, n.name from tracker.visits v join tracker.players p on p.person = v.person join tracker.venues n on n.id = v.venue
    where v.stop is null and v.seen > ${new Date(now.getTime() - 6 * MIN)} order by v.person, v.start desc`;
  return new Map(rows.map((r) => [String(r.person), { addr: String(r.addr), name: String(r.name) }]));
}

async function sessionsOf(person: string, pages: number, size: number, now: Date) {
  let url: string | null = `/players/${person}/relationships/sessions?page[size]=${size}&include=server&fields[server]=name,ip,port`;
  for (let i = 0; url && i < pages; i++) {
    const r: Json = await get(url);
    await saveVenues(r.included ?? []);
    await save(rowsOf(r.data), now);
    url = r.links?.next?.startsWith(API + "/") ? r.links.next : null;
  }
}
// Всё об одном игроке: серверы за всё время и прошлые сеансы на любых серверах
export async function loadPerson(person: string, pages: number) {
  const [had] = await sql`select 1 from tracker.person_info where id = ${person} and at > now() - interval '15 minutes'`;
  if (had && pages < 10) return;
  const now = new Date(), r = await get(`/players/${person}?include=server&fields[server]=name,ip,port`);
  const servers = (r.included ?? []).filter((s: Json) => s.type === "server" && s.meta && s.relationships?.game?.data?.id === "rust")
    .map((s: Json) => ({ id: s.id, name: str(s.attributes.name, 200), hours: Math.round(s.meta.timePlayed / 360) / 10, first: s.meta.firstSeen, last: s.meta.lastSeen }))
    .sort((a: { hours: number }, b: { hours: number }) => b.hours - a.hours);
  const info = { known: r.data.attributes.createdAt, hours: Math.round(servers.reduce((n: number, s: { hours: number }) => n + s.hours, 0)), count: servers.length, servers: servers.slice(0, 40) };
  await sessionsOf(person, pages, 100, now);
  await sql`insert into tracker.person_info (id, at, data) values (${person}, ${now}, ${sql.json(info)}) on conflict (id) do update set at = excluded.at, data = excluded.data`;
}

// ---------- Связь со Steam ----------
export async function link(playerId: string, person: string, how: string) {
  const r = await sql`update tracker.players set person = ${person}, person_how = ${how}, person_not = null, visits_at = null where id = ${playerId}
    and not exists (select 1 from tracker.players where person = ${person} and id <> ${playerId}) returning id`;
  if (r.length) await loadPerson(person, 10).catch((e) => console.error(e));
  return r.length > 0;
}
const plain = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
// Steam говорит, на каком сервере человек и когда он зашёл. Ищем на этом сервере того, кто зашёл тогда же под тем же ником.
// Если ник другой, сверяем только время входа и выхода, но требуем три совпадения.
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
      const left_ = (x: Row) => !!x.e && Date.parse(x.e) >= last - MIN && Date.parse(x.e) <= last + 4.5 * MIN;
      const names = new Set((t.nicks ?? []).map(plain));
      let same = list.filter((x) => names.has(plain(x.n)));
      if (new Set(same.map((x) => x.p)).size > 1) same = same.filter((x) => (!sawStart || near(x)) && (open || left_(x)));
      const ids = [...new Set(same.map((x) => x.p))];
      if (ids.length === 1 && await link(t.id, ids[0], "nick")) { done.add(t.id); continue; }
      if (open) continue; // пока он на сервере, пробуем и дальше
      if (sawStart) for (const x of list.filter((x) => near(x) && left_(x))) await sql`insert into tracker.guesses values (${t.id}, ${x.p}, ${t.sid}) on conflict do nothing`;
      await sql`update tracker.sessions set tried = true where id = ${t.sid}`;
      const [a, b] = await sql`select person, count(*)::int as n from tracker.guesses where player_id = ${t.id} group by 1 order by 2 desc limit 2`;
      if (a && a.n >= 3 && a.n - (b?.n ?? 0) >= 2 && await link(t.id, a.person, "time")) done.add(t.id);
    } catch (e) { console.error(e); problems.add(trouble(e)); }
  }
}

// ---------- Отдельное задание: прошлые месяцы и сверка последних часов ----------
export async function historyJob() {
  if (!hasLive()) return;
  const now = Date.now(), venues = await sql`select v.id, v.back_to, v.fresh_at from tracker.venues v where v.id in (select venue from tracker.servers where venue is not null) order by v.id`;
  const [{ size }] = await sql`select pg_total_relation_size('tracker.visits')::float8 as size`;
  let steps = 8;
  const span = async (venue: string, from: number, to: number): Promise<void> => {
    steps--;
    try { await save(await between(venue, from, to), new Date()); } catch (e) {
      if (!(e instanceof Refused) || e.status !== 400 || to - from < 20 * MIN) throw e;
      const mid = Math.round((from + to) / 2); // больше 5000 сеансов за раз не отдают, делим пополам
      await span(venue, mid, to); await span(venue, from, mid);
    }
  };
  for (const v of venues) {
    try {
      // Сверка: точное время выхода и короткие заходы между проверками
      if (!v.fresh_at || now - v.fresh_at.getTime() > 30 * MIN) {
        let from = Math.max((v.fresh_at?.getTime() ?? now) - 3 * HOUR, now - DEPTH);
        while (from < now && steps > 0 && left > 60) { const to = Math.min(now, from + 6 * HOUR); await span(v.id, from, to); from = to; await sql`update tracker.venues set fresh_at = ${new Date(to)} where id = ${v.id}`; }
      }
      let back = v.back_to?.getTime() ?? now;
      const share = Math.ceil(steps / (venues.length - venues.indexOf(v)));
      for (let i = 0; i < share && back > now - DEPTH && left > 60 && size < ROOM; i++) {
        const from = Math.max(now - DEPTH, back - 6 * HOUR);
        await span(v.id, from, back); back = from;
        await sql`update tracker.venues set back_to = ${new Date(back)} where id = ${v.id}`;
      }
    } catch (e) { console.error(e); }
  }
  const day = new Date(now).toISOString().slice(0, 10);
  if ((await setting("cleaned")) !== day) {
    // Старше 4 месяцев храним только тех, кто в трекере
    await sql`delete from tracker.visits v where start < now() - interval '120 days' and not exists (select 1 from tracker.players p where p.person = v.person)`;
    await sql`delete from tracker.people q where last < now() - interval '120 days' and not exists (select 1 from tracker.players p where p.person = q.id)`;
    await sql`delete from tracker.person_info where at < now() - interval '14 days' and not exists (select 1 from tracker.players p where p.person = person_info.id)`;
    await saveSetting("cleaned", day);
  }
}

// ---------- Для страниц сайта ----------
// Кто играет в одно время с игроком на ваших серверах. Доля: общее время к времени обоих. Проверено на кланах с тегами: соклановцы попадают в верх списка
const tagOf = (nick: string) => /^\s*[[({|]\s*([^\])}|]{2,10}?)\s*[\])}|]/.exec(nick)?.[1].toLowerCase();
export async function together(person: string) {
  const own = await sql`select nick from tracker.people where id = ${person} and last > now() - interval '45 days'`;
  const tags = [...new Set(own.map((n) => tagOf(n.nick)).filter(Boolean))] as string[];
  const same = tags.length ? await sql`select distinct id, nick from tracker.people where last > now() - interval '45 days' and id <> ${person} and exists (select 1 from jsonb_array_elements_text(${sql.json(tags)}) t where strpos(lower(nick), t) > 0) limit 2000` : [];
  const clan = [...new Set(same.filter((n) => tags.includes(tagOf(n.nick) ?? "")).map((n) => String(n.id)))].slice(0, 60);
  return await sql`with watched as materialized (select venue from tracker.servers where venue is not null),
    mine as materialized (select venue, start, coalesce(stop, seen) as stop from tracker.visits where person = ${person} and start > now() - interval '45 days' and venue in (select venue from watched) order by start desc limit 300),
    me as (select coalesce(sum(extract(epoch from stop - start)), 0) as s from mine),
    near as (select v.person, sum(extract(epoch from least(m.stop, coalesce(v.stop, v.seen)) - greatest(m.start, v.start))) as s, count(distinct m.start::date)::int as days, max(v.start) as last
      from mine m join tracker.visits v on v.venue = m.venue and v.start between m.start - interval '16 hours' and m.stop and coalesce(v.stop, v.seen) > m.start and v.person <> ${person} group by 1),
    clan as (select value::bigint as person from jsonb_array_elements_text(${sql.json(clan)})),
    picked as ((select person, s, days, last from near where days >= 3 order by s desc limit 150)
      union select c.person, coalesce(n.s, 0), coalesce(n.days, 0), n.last from clan c left join near n on n.person = c.person),
    rated as (select x.*, exists (select 1 from clan c where c.person = x.person) as tag, coalesce(x.s / nullif(me.s + t.s - x.s, 0), 0) as part from picked x cross join me
      cross join lateral (select coalesce(sum(extract(epoch from coalesce(q.stop, q.seen) - q.start)), 0) as s from tracker.visits q where q.person = x.person and q.start > now() - interval '45 days' and q.venue in (select venue from watched)) t)
    select r.person as id, (select nick from tracker.people where id = r.person order by last desc limit 1) as nick, p.steam_id, r.tag, r.days, r.last, round(r.part::numeric * 100)::int as part, round(r.s / 60)::int as mins
    from rated r left join tracker.players p on p.person = r.person where r.tag or r.part >= 0.15 order by r.tag desc, r.part * sqrt(r.days) desc limit 15`;
}
export const infoOf = async (person: string | null) => (person ? (await sql`select data from tracker.person_info where id = ${person}`)[0]?.data ?? null : null);
