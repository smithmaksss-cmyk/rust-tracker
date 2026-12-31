// Трекер игроков Rust: поиск и профили игроков, данные для сайта, проверка по расписанию.
import { type Args, Bad, failed, guard, newToken, num, passHash, random, same, saveSetting, setPassword, setting, sha, sql, str } from "./core.ts";
import { deepCheck } from "./deep.ts";
import { hasLive, hereNow, historyJob, infoOf, link, linkPlayers, liveCheck, loadPerson, together } from "./live.ts";
import { type Happened, note, presence as presenceEvents, sendToTelegram } from "./events.ts";
import { banCounts, checkKey, each, fullProfile, pick, presenceOf, resolveSteam, RUST, searchSteam, serversAt, type Steam, steamInfo } from "./steam.ts";

const SITE = "https://smithmaksss-cmyk.github.io";
const GAP_MS = 7 * 60_000; // проверки идут раз в 2 минуты; короткий пропуск сеанс не рвёт

// ---------- Проверка игроков ----------
async function poll(manual: boolean) {
  const wait = manual ? 20 : 60;
  const lock = await sql`insert into tracker.settings values ('poll_started', extract(epoch from now())::text)
    on conflict (k) do update set v = excluded.v where excluded.v::float - tracker.settings.v::float > ${wait} returning 1`;
  if (!lock.length) return;
  const problems = new Set<string>();
  const key = await setting("steam_key");
  const now = new Date();

  const servers = await sql`select * from tracker.servers`;
  for (const s of servers) {
    try { s.ip = /^\d+\.\d+\.\d+\.\d+$/.test(s.host) ? s.host : (await Deno.resolveDns(s.host, "A"))[0] ?? s.ip; } catch { /* останется прошлый адрес */ }
    if (!key || !s.ip) { await sql`update tracker.servers set ip = ${s.ip ?? null} where id = ${s.id}`; continue; }
    try {
      const live = pick(await serversAt(s.ip, key), s.port);
      if (live) s.name = live.name;
      await sql`update tracker.servers set ip = ${s.ip}, name = ${s.name}, up = ${!!live}, online = ${live?.players ?? 0}, slots = ${live?.max_players ?? null}, checked = ${now} where id = ${s.id}`;
    } catch (e) { problems.add((e as Error).message); }
  }

  await liveCheck(problems, now);
  const here = await hereNow(now);
  const players = await sql`select id, steam_id, nick, avatar, notify, told, bans, person from tracker.players`;
  let steam = new Map<string, Steam>();
  if (players.length) { try { steam = await steamInfo(players.map((p) => p.steam_id), key, problems); } catch (e) { problems.add((e as Error).message); } }

  let inRust = 0, withAddr = 0;
  const happened: Happened[] = [];
  await each([...players], 4, async (p) => {
    const st = steam.get(p.steam_id);
    if (!st) return; // Steam не ответил про игрока: ничего не меняем, сайт покажет, что данные старые
    const nick = str(st.nick, 64) || p.nick;
    await sql`insert into tracker.nicks (player_id, nick, first, last) values (${p.id}, ${nick}, ${now}, ${now}) on conflict (player_id, nick) do update set last = excluded.last`;
    let state = stateOf(st);
    let presence = "", session: Awaited<ReturnType<typeof keepSession>> | null = null;
    if (state === "rust") { inRust++; if (st.addr) withAddr++; }
    // Сервер видит игрока, даже если в Steam он невидимка или скрыл игру
    const at = p.person ? here.get(String(p.person)) : undefined;
    if (at?.addr) { state = "rust"; st.addr ||= at.addr; }
    if (state === "rust") {
      if (st.game === RUST) presence = await presenceOf(p.steam_id);
      if (presence === "Main menu" && !st.addr) state = "menu";
      else session = await keepSession(p.id, st.addr, presence, servers as unknown as Args[], key, now);
    }
    await sql`update tracker.players set nick = ${nick}, avatar = ${st.avatar || p.avatar}, is_public = ${st.isPublic}, state = ${state}, presence = ${presence}, session_id = ${session?.id ?? null}, checked = ${now} where id = ${p.id}`;
    happened.push(...await presenceEvents({ id: p.id, nick: p.nick, notify: p.notify, told: p.told }, nick, session, now, GAP_MS));
  });
  if (key && players.length && Date.now() - Date.parse((await setting("bans_at")) ?? "0") > 60 * 60_000) {
    const bans = await banCounts(players.map((p) => p.steam_id), key);
    for (const p of players) {
      const n = bans.get(p.steam_id);
      if (n === undefined || n === p.bans) continue;
      if (p.bans !== null && n > p.bans) happened.push(await note({ id: p.id, nick: p.nick, notify: p.notify, told: p.told }, "ban", String(n), String(p.bans), now));
      await sql`update tracker.players set bans = ${n} where id = ${p.id}`;
    }
    await saveSetting("bans_at", now.toISOString());
  }
  await sendToTelegram(happened.filter((e) => e.notify));
  if (key && players.length) { try { await deepCheck(key, steam, now); } catch (e) { console.error(e); problems.add("Не удалось обновить статистику"); } }
  if (key && inRust) {
    const [a, b] = ((await setting("addr_stats")) ?? "0:0").split(":").map(Number);
    await saveSetting("addr_stats", `${a + withAddr}:${b + inRust}`);
  }
  await linkPlayers(problems, now);
  await saveSetting("problems", JSON.stringify([...problems]));
  await saveSetting("last_poll", now.toISOString());
  await sql`delete from tracker.login_fails where at < now() - interval '1 day'`;
  await sql`delete from tracker.profiles where at < now() - interval '7 days'`;
  await sql`delete from tracker.events where at < now() - interval '60 days'`;
  await sql`delete from tracker.shares where expires < now()`;
}

const stateOf = (st: Pick<Steam, "game" | "online" | "isPublic">) => (st.game === RUST ? "rust" : st.game ? "other" : st.online ? "online" : st.isPublic ? "offline" : "hidden");
async function rememberNicks(playerId: number, list: { nick: string; at: string | Date | null }[]) {
  for (const n of list) await sql`insert into tracker.nicks (player_id, nick, first, last) values (${playerId}, ${n.nick}, ${n.at}, ${n.at}) on conflict (player_id, nick) do update set first = least(tracker.nicks.first, excluded.first)`;
}

async function keepSession(playerId: number, addr: string, presence: string, servers: Args[], key: string | undefined, now: Date): Promise<{ id: string; place: string; label: string }> {
  const [prev] = await sql`select * from tracker.sessions where player_id = ${playerId} order by last desc, id desc limit 1`;
  const fresh = prev && now.getTime() - prev.last.getTime() <= GAP_MS;
  let place = "rust", label = "";
  if (addr) {
    const [ip, port] = addr.split(":");
    const s = servers.find((x) => x.ip === ip && x.port === Number(port));
    place = addr;
    label = s ? String(s.name) : await placeName(addr, key);
  }
  // Адрес может пропасть на одну проверку: если человек никуда не подключается, это тот же сеанс
  if (fresh && prev.place !== "hours" && (prev.place === place || (!addr && !presence.startsWith("Connecting")))) {
    await sql`update tracker.sessions set last = ${now} ${addr && label ? sql`, label = ${label}` : sql``} where id = ${prev.id}`;
    return { id: prev.id, place: prev.place, label: addr && label ? label : prev.label };
  }
  const [added] = await sql`insert into tracker.sessions (player_id, place, label, start, last) values (${playerId}, ${place}, ${label}, ${now}, ${now}) returning id`;
  return { id: added.id, place, label };
}
// Понятные названия для набора адресов; за один раз спрашиваем у Steam не больше 12 новых
async function labels(addrs: string[], key?: string) {
  const out = new Map<string, string>(), servers = await sql`select name, ip, port from tracker.servers`;
  for (const a of [...new Set(addrs.filter(Boolean))].slice(0, 12)) out.set(a, servers.find((s) => `${s.ip}:${s.port}` === a)?.name ?? await placeName(a, key));
  return (a: string) => (a ? out.get(a) ?? a : "");
}
async function placeName(addr: string, key?: string) {
  const [known] = await sql`select name, checked < now() - interval '1 day' as old from tracker.places where addr = ${addr}`;
  if (known && !known.old) return known.name || addr;
  const [ip, port] = addr.split(":");
  let name = known?.name ?? "";
  if (key) { try { name = pick(await serversAt(ip, key), Number(port))?.name ?? name; } catch { /* покажем адрес */ } }
  await sql`insert into tracker.places (addr, name) values (${addr}, ${name}) on conflict (addr) do update set name = excluded.name, checked = now()`;
  return name || addr;
}

// ---------- Действия сайта ----------
const one = async (id: unknown) => {
  const [p] = await sql`select * from tracker.players where id = ${num(id)}`;
  if (!p) throw new Bad("Игрок не найден", 404);
  return p;
};

// Где игрок сейчас: список сервера точнее, иначе то, что показал Steam
const hereSql = sql`(select json_build_object('label', label, 'place', place, 'start', start) from (
  (select n.name as label, n.addr as place, v.start, 0 as o from tracker.visits v join tracker.venues n on n.id = v.venue where v.person = p.person and v.stop is null and v.seen > now() - interval '10 minutes' order by v.start desc limit 1)
  union all select s.label, s.place, s.start, 1 from tracker.sessions s where s.id = p.session_id order by o limit 1) h)`;
const since = sql`case when p.person is null then p.created else least(p.created, now() - interval '88 days') end`;

async function profileOf(id: string) {
  if (!/^7656119\d{10}$/.test(id)) throw new Bad("Игрок не найден", 404);
  const [cached] = await sql`select data from tracker.profiles where steam_id = ${id} and at > now() - interval '10 minutes'`;
  let steam = cached?.data, problem = "";
  if (!steam) {
    try {
      steam = await fullProfile(id, await setting("steam_key"));
      await sql`insert into tracker.profiles (steam_id, data) values (${id}, ${sql.json(steam)}) on conflict (steam_id) do update set data = excluded.data, at = now()`;
    } catch (e) {
      if (!(e instanceof Bad) || e.code === 404) throw e;
      problem = e.message;
      steam = (await sql`select data from tracker.profiles where steam_id = ${id}`)[0]?.data ?? null;
    }
  }
  if (steam) {
    const label = await labels([steam.addr, ...steam.friends.map((f: { addr: string }) => f.addr)], await setting("steam_key"));
    steam = { ...steam, state: stateOf(steam), label: label(steam.addr),
      friends: steam.friends.map((f: { addr: string }) => ({ ...f, label: label(f.addr), near: !!steam.addr && f.addr === steam.addr })).sort((a: { near: boolean; addr: string }, b: { near: boolean; addr: string }) => Number(b.near) - Number(a.near) || Number(!!b.addr) - Number(!!a.addr)).slice(0, 40) };
  }
  const [p] = await sql`select id, steam_id, nick, grp, note, notify, avatar, is_public, state, presence, session_id, created, checked, person, person_how, ${since} as since, ${hereSql} as here from tracker.players p where steam_id = ${id}`;
  if (!p) {
    if (!steam) throw new Bad(problem, 502);
    return { now: new Date(), problem, steam, player: null, nicks: steam.nicks.map((n: { nick: string; at: string }) => ({ nick: n.nick, first: n.at })), sessions: [], days: [], mates: [], pals: [], info: null, live: hasLive() };
  }
  if (steam) await rememberNicks(p.id, steam.nicks);
  const [nicks, sessions, log, mates, pals, info] = await Promise.all([
    sql`select nick, min(first) as first from (select nick, first from tracker.nicks where player_id = ${p.id} union all select nick, first from tracker.people where id = ${p.person}) q group by nick order by min(first) desc nulls last limit 40`,
    sql`select id, place, label, start, last from tracker.timeline where player_id = ${p.id} order by last desc, id desc limit 1500`,
    sql`select day::text, base, data from tracker.stats_log where player_id = ${p.id} order by day desc limit 31`,
    sql`select steam_id as id, nick, avatar, first, last, minutes from tracker.mates where player_id = ${p.id} order by minutes desc, last desc limit 30`,
    p.person ? together(p.person) : [],
    infoOf(p.person),
  ]);
  // Прирост за день: счётчики на конец дня минус счётчики на конец прошлого записанного дня
  const days = log.slice(0, 30).map((d, i) => {
    const from = log[i + 1]?.data ?? d.base;
    return { day: d.day, grown: Object.fromEntries(Object.entries(d.data as Record<string, number>).map(([k, v]) => [k, v - (from[k] ?? 0)]).filter(([, v]) => (v as number) > 0)) };
  });
  return { now: new Date(), problem, steam, player: p, nicks, sessions, days, mates, pals, info, live: hasLive() };
}

// Кто-то уже есть в базе: только переносим в состав. Нового добавляем вместе с известными никами
async function addPlayer(st: Steam, grp: string) {
  const [had] = await sql`select id, grp from tracker.players where steam_id = ${st.id}`;
  if (had) { if (grp && had.grp !== grp) await sql`update tracker.players set grp = ${grp} where id = ${had.id}`; return false; }
  const [{ n }] = await sql`select count(*)::int as n from tracker.players`;
  if (n >= 200) throw new Bad("Трекер уже записывает 200 игроков, это предел");
  const nick = str(st.nick, 64) || st.id;
  const [p] = await sql`insert into tracker.players (steam_id, nick, avatar, is_public, grp) values (${st.id}, ${nick}, ${st.avatar}, ${st.isPublic}, ${grp}) on conflict do nothing returning id`;
  if (!p) return false;
  const [known] = await sql`select data from tracker.profiles where steam_id = ${st.id}`;
  if (known) await rememberNicks(p.id, known.data.nicks);
  await sql`insert into tracker.nicks (player_id, nick) values (${p.id}, ${nick}) on conflict do nothing`;
  return true;
}

const actions: Record<string, (a: Args) => Promise<unknown>> = {
  async overview() {
    const [players, recent, nicks, servers, s] = await Promise.all([
      sql`select p.id, p.steam_id, p.nick, p.grp, p.avatar, p.is_public, p.state, p.presence, p.checked, p.person, ${hereSql} as here, (select max(last) from tracker.timeline where player_id = p.id) as last_rust from tracker.players p`,
      sql`select id, player_id, place, label, start, last from tracker.timeline where last > now() - interval '7 days' order by start`,
      sql`select player_id, nick from tracker.nicks`,
      sql`select s.id, s.name, s.host, s.port, s.ip, s.up, s.online, s.slots, s.checked, s.venue, v.checked as listed, v.back_to from tracker.servers s left join tracker.venues v on v.id = s.venue order by s.id`,
      sql`select k, v from tracker.settings where k in ('last_poll', 'problems', 'addr_stats', 'steam_key')`,
    ]);
    const o = Object.fromEntries(s.map((x) => [x.k, x.v]));
    const [seen, total] = (o.addr_stats ?? "0:0").split(":").map(Number);
    return { now: new Date(), lastPoll: o.last_poll ?? null, problems: JSON.parse(o.problems ?? "[]"), hasKey: !!o.steam_key, live: hasLive(), addrSeen: seen, addrTotal: total, players, recent, nicks, servers };
  },
  // Поиск: сначала свои игроки (и их старые ники), потом люди из Steam; кто сейчас в Rust, выше
  async search(a) {
    const q = str(a.q, 200);
    if (/^\d{17}$|steamcommunity\.com\//i.test(q)) return { open: (await resolveSteam(q)).id };
    if (q.length < 2) throw new Bad("Введите хотя бы 2 символа ника");
    const mine = await sql`select p.steam_id as id, p.nick, p.avatar, p.state, coalesce(${hereSql}->>'label', '') as label, (select string_agg(n.nick, ', ' order by n.first desc) from tracker.nicks n where n.player_id = p.id and n.nick <> p.nick) as aka
      from tracker.players p where strpos(lower(p.nick), lower(${q})) > 0 or exists (select 1 from tracker.nicks n where n.player_id = p.id and strpos(lower(n.nick), lower(${q})) > 0) or exists (select 1 from tracker.people n where n.id = p.person and strpos(lower(n.nick), lower(${q})) > 0) order by p.nick limit 20`;
    // Те, кого трекер видел на ваших серверах, в том числе под старыми никами
    const there = await sql`with hit as (select id, max(last) as last, bool_or(lower(nick) = lower(${q})) as same, (array_agg(nick order by last desc))[1] as found from tracker.people where strpos(lower(nick), lower(${q})) > 0 group by id order by same desc, last desc limit 30)
      select h.id, h.last, h.found, (select nick from tracker.people where id = h.id order by last desc limit 1) as nick,
        (select n.name from tracker.visits v join tracker.venues n on n.id = v.venue where v.person = h.id and v.stop is null and v.seen > now() - interval '10 minutes' limit 1) as label
      from hit h where not exists (select 1 from tracker.players p where p.person = h.id) order by h.same desc, h.last desc`;
    const own = new Set(mine.map((p) => p.id));
    let found: Awaited<ReturnType<typeof searchSteam>> = [], problem = "";
    try { found = (await searchSteam(q)).filter((p) => !own.has(p.id)); } catch (e) { problem = (e as Error).message; }
    const key = await setting("steam_key");
    const live = await steamInfo(found.map((p) => p.id), key, new Set()).catch(() => new Map<string, Steam>());
    const label = await labels([...live.values()].map((s) => s.addr), key);
    const steam = found.map((p) => {
      const st = live.get(p.id);
      return { ...p, state: st ? stateOf(st) : "new", label: label(st?.addr ?? "") };
    }).sort((x, y) => Number(y.state === "rust") - Number(x.state === "rust"));
    return { mine, steam, there, problem };
  },
  profile: (a) => profileOf(str(a.id, 17)),
  async follow(a) {
    const st = await resolveSteam(str(a.id, 200));
    if (await addPlayer(st, str(a.grp, 40))) await poll(true);
    return { id: st.id };
  },
  // Список ссылок или SteamID в один состав
  async follow_many(a) {
    const grp = str(a.grp, 40), list = [...new Set(str(a.list, 10_000).split(/[\s,;]+/).filter(Boolean))];
    if (!grp) throw new Bad("Назовите состав");
    if (!list.length) throw new Bad("Вставьте ссылки на профили Steam или SteamID");
    if (list.length > 40) throw new Bad("За один раз можно добавить не больше 40 игроков");
    const bad: string[] = [], found: Steam[] = [];
    await each(list, 4, async (one) => { try { found.push(await resolveSteam(one)); } catch { bad.push(one.slice(0, 80)); } });
    let added = 0;
    for (const st of found) if (await addPlayer(st, grp)) added++;
    if (added) await poll(true);
    return { added, moved: found.length - added, bad };
  },
  // Кто сейчас на сервере
  async server(a) {
    const [s] = await sql`select s.id, s.name, s.ip, s.port, s.up, s.online, s.slots, s.venue, v.checked, v.back_to from tracker.servers s left join tracker.venues v on v.id = s.venue where s.id = ${num(a.id)}`;
    if (!s) throw new Bad("Такого сервера в трекере нет", 404);
    const list = !s.venue ? [] : await sql`select v.person as id, v.start, (select nick from tracker.people where id = v.person order by last desc limit 1) as nick, p.steam_id, p.grp, m.mins, m.days
      from tracker.visits v left join tracker.players p on p.person = v.person
      cross join lateral (select round(sum(extract(epoch from coalesce(x.stop, x.seen) - x.start)) / 60)::int as mins, count(distinct x.start::date)::int as days from tracker.visits x where x.person = v.person and x.venue = v.venue and x.start > now() - interval '30 days') m
      where v.venue = ${s.venue} and v.stop is null and v.seen > now() - interval '10 minutes' order by m.mins desc`;
    return { now: new Date(), live: hasLive(), server: s, list };
  },
  // Игрок с сервера, у которого Steam пока неизвестен
  async person(a) {
    const id = str(a.id, 15);
    if (!/^\d+$/.test(id)) throw new Bad("Игрок не найден", 404);
    const [tracked] = await sql`select steam_id from tracker.players where person = ${id}`;
    if (tracked) return { open: tracked.steam_id };
    let problem = "";
    if (hasLive()) await loadPerson(id, 3).catch((e) => { console.error(e); problem = "Не удалось обновить историю игрока, показываю сохранённое"; });
    const [nicks, sessions, pals, info] = await Promise.all([
      sql`select nick, first, last from tracker.people where id = ${id} order by last desc limit 40`,
      sql`select v.venue || '-' || extract(epoch from v.start)::bigint as id, coalesce(n.addr, '') as place, coalesce(n.name, '') as label, v.start, coalesce(v.stop, v.seen) as last, v.stop is null and v.seen > now() - interval '10 minutes' as open from tracker.visits v left join tracker.venues n on n.id = v.venue where v.person = ${id} order by v.start desc limit 1500`,
      together(id), infoOf(id)]);
    if (!nicks.length) throw new Bad("Игрок не найден", 404);
    return { now: new Date(), id, problem, nicks, sessions, pals, info, since: new Date(Date.now() - 88 * 86_400_000) };
  },
  // Ищем Steam игрока: тот же ник и тот же сервер прямо сейчас. Или владелец сам дал ссылку
  async person_steam(a) {
    const id = str(a.id, 15), given = str(a.steam, 200);
    if (!/^\d+$/.test(id)) throw new Bad("Игрок не найден", 404);
    let st: Steam | undefined;
    if (given) st = await resolveSteam(given);
    else {
      const [p] = await sql`select q.nick, n.addr from tracker.people q left join tracker.visits v on v.person = q.id and v.stop is null and v.seen > now() - interval '10 minutes' left join tracker.venues n on n.id = v.venue where q.id = ${id} order by q.last desc limit 1`;
      if (!p) throw new Bad("Игрок не найден", 404);
      if (!p.addr) throw new Bad("Сейчас его нет на сервере. Автоматически найти Steam можно, только пока он играет");
      const found = await searchSteam(p.nick), live = await steamInfo(found.map((f) => f.id), await setting("steam_key"), new Set());
      const hit = [...live.values()].filter((x) => x.addr === p.addr && str(x.nick, 64).toLowerCase() === p.nick.toLowerCase());
      if (hit.length !== 1) throw new Bad("Не нашёл: профиль закрыт, ник в Steam другой или Steam не показывает его сервер");
      st = hit[0];
    }
    await addPlayer(st, "");
    const [p] = await sql`select id from tracker.players where steam_id = ${st.id}`;
    if (!await link(p.id, id, given ? "hand" : "nick")) throw new Bad("Этот игрок уже привязан к другому Steam");
    await poll(true);
    return { id: st.id };
  },
  async unlink(a) {
    const p = await one(a.id);
    await sql`update tracker.players set person_not = person, person = null, person_how = '' where id = ${p.id}`;
    await sql`delete from tracker.guesses where player_id = ${p.id}`;
    return {};
  },
  async leave_squad(a) { const p = await one(a.id); await sql`update tracker.players set grp = '' where id = ${p.id}`; return {}; },
  async squad(a) {
    const grp = str(a.name, 40);
    const members = await sql`select id, steam_id, nick, avatar, is_public, state, presence, person, checked, ${since} as since, ${hereSql} as here, (select max(last) from tracker.timeline where player_id = p.id) as last_rust from tracker.players p where grp = ${grp} order by nick`;
    if (!grp || !members.length) throw new Bad("В этом составе никого нет", 404);
    const sessions = await sql`select id, player_id, place, label, start, last from tracker.timeline where player_id in ${sql(members.map((m) => m.id))} and last > now() - interval '28 days' order by start`;
    return { now: new Date(), name: grp, members, sessions };
  },
  async events() {
    return await sql`select e.id, e.at, e.kind, e.text, e.was, p.nick, p.steam_id, p.avatar, p.grp from tracker.events e join tracker.players p on p.id = e.player_id order by e.at desc, e.id desc limit 200`;
  },
  async share(a) {
    const id = str(a.id, 17);
    if (!/^7656119\d{10}$/.test(id)) throw new Bad("Игрок не найден", 404);
    const token = random(16);
    await sql`insert into tracker.shares values (${await sha(token)}, ${id}, now() + interval '3 days')`;
    return { token };
  },
  async save(a) {
    const p = await one(a.id);
    await sql`update tracker.players set grp = ${str(a.grp, 40)}, note = ${str(a.note, 2000)}, notify = ${a.notify === true} where id = ${p.id}`;
    return {};
  },
  async remove(a) { const p = await one(a.id); await sql`delete from tracker.players where id = ${p.id}`; return {}; },
  async server_add(a) {
    const m = /^(?:client\.)?(?:connect\s+)?([a-z0-9][a-z0-9.-]+):(\d{1,5})$/i.exec(str(a.address, 200));
    if (!m || Number(m[2]) > 65535) throw new Bad("Нужен адрес для входа вида long.rustoria.uk:28010");
    const [{ n }] = await sql`select count(*)::int as n from tracker.servers`;
    if (n >= 20) throw new Bad("В трекере уже 20 серверов, это предел");
    const host = m[1].toLowerCase();
    const r = await sql`insert into tracker.servers (name, host, port) values (${`${host}:${m[2]}`}, ${host}, ${Number(m[2])}) on conflict do nothing returning id`;
    if (!r.length) throw new Bad("Этот сервер уже добавлен");
    await poll(true);
    return {};
  },
  async server_remove(a) { await sql`delete from tracker.servers where id = ${num(a.id)}`; return {}; },
  async steam_key(a) {
    const key = str(a.key, 64);
    if (!key) { await sql`delete from tracker.settings where k in ('steam_key', 'addr_stats')`; return {}; }
    if (!/^[0-9a-f]{32}$/i.test(key)) throw new Bad("Ключ Steam состоит из 32 символов: цифры и буквы от A до F");
    await checkKey(key);
    await sql`delete from tracker.profiles`;
    await saveSetting("steam_key", key);
    await poll(true);
    return {};
  },
  async password(a) { await setPassword(str(a.password, 200)); return { token: await newToken() }; },
  async poll() { await poll(true); return {}; },
};

Deno.serve(async (req) => {
  const headers = { "content-type": "application/json", "access-control-allow-origin": SITE, "access-control-allow-headers": "content-type, x-token", "access-control-allow-methods": "POST", "access-control-max-age": "86400", "cache-control": "no-store", vary: "origin" };
  const send = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return send({ error: "Не найдено" }, 404);
  try {
    const raw = await req.text();
    if (raw.length > 20_000) throw new Bad("Слишком большой запрос", 413);
    let a: Args;
    try { a = JSON.parse(raw || "{}"); } catch { throw new Bad("Неверный запрос"); }
    if (!a || typeof a !== "object") throw new Bad("Неверный запрос");
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 60) || "?";

    const cron = req.headers.get("x-cron");
    if (cron) {
      if (!same(cron, (await setting("cron_secret")) ?? "")) throw new Bad("Нет доступа", 401);
      if (a.job === "history") await historyJob(); else await poll(false);
      return send({ ok: true });
    }
    if (a.action === "setup") { // один раз: владелец по одноразовой ссылке задаёт пароль
      await guard(ip);
      const code = await setting("setup_code");
      if (!code || !same(await sha(str(a.code, 100)), code)) { await failed(ip); throw new Bad("Ссылка для первого входа уже использована или неверна", 401); }
      await setPassword(str(a.password, 200));
      await sql`delete from tracker.settings where k = 'setup_code'`;
      return send({ token: await newToken() });
    }
    if (a.action === "login") {
      await guard(ip);
      const [salt, hash] = ((await setting("password")) ?? ":").split(":");
      if (!hash) throw new Bad("Пароль ещё не задан. Откройте ссылку для первого входа", 401);
      if (!same(await passHash(str(a.password, 200), salt), hash)) { await failed(ip); throw new Bad("Неверный пароль", 401); }
      return send({ token: await newToken() });
    }
    if (a.action === "shared") { // отчёт по временной ссылке: без пароля, без заметок и состава
      const [s] = await sql`select steam_id from tracker.shares where hash = ${await sha(str(a.token, 64))} and expires > now()`;
      if (!s) throw new Bad("Ссылка на отчёт больше не работает: она действует 3 дня", 404);
      const r = await profileOf(s.steam_id);
      return send({ ...r, player: r.player && { ...r.player, note: "", grp: "", notify: false } });
    }
    const token = await sha(req.headers.get("x-token") ?? "");
    const ok = await sql`update tracker.tokens set used = now() where hash = ${token} returning 1`;
    if (!ok.length) throw new Bad("Войдите заново", 401);
    if (a.action === "logout") { await sql`delete from tracker.tokens where hash = ${token}`; return send({}); }
    const run = typeof a.action === "string" && Object.hasOwn(actions, a.action) ? actions[a.action] : null;
    if (!run) throw new Bad("Не найдено", 404);
    return send(await run(a));
  } catch (e) {
    if (e instanceof Bad) return send({ error: e.message }, e.code);
    console.error(e);
    return send({ error: "Внутренняя ошибка сервера" }, 500);
  }
});
