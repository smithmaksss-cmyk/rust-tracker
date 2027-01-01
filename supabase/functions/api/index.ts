// Трекер игроков Rust: поиск и профили игроков, данные для сайта, проверка по расписанию.
import { type Args, Bad, failed, guard, newToken, num, passHash, random, same, saveSetting, setPassword, setting, sha, sql, str } from "./core.ts";
import { record } from "./deep.ts";
import { findPerson, forget, guessesFor, hasLive, hereNow, link, linkPlayers, liveCheck, personFrom } from "./live.ts";
import { type Happened, note, presence as presenceEvents } from "./events.ts";
import { begin, botStart, botStop, byButton, byCode, bySite, checkRoles, fromBot, inList, KINDS, limits, listOf, notify, seenBy, setAlerts, testEvents, tidy, type User } from "./people.ts";
import { aliases, banCounts, checkKey, each, fullProfile, pick, presenceOf, resolveSteam, RUST, searchSteam, serversAt, type Steam, steamInfo } from "./steam.ts";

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

  await liveCheck(problems, now);
  const here = await hereNow(now);
  const players = await sql`select id, steam_id, nick, avatar, told, bans, person from tracker.players where idle_since is null`;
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
      else session = await keepSession(p.id, st.addr, presence, key, now);
    }
    await sql`update tracker.players set nick = ${nick}, avatar = ${st.avatar || p.avatar}, is_public = ${st.isPublic}, state = ${state}, presence = ${presence}, session_id = ${session?.id ?? null}, checked = ${now} where id = ${p.id}`;
    happened.push(...await presenceEvents({ id: p.id, nick: p.nick, told: p.told }, nick, session, now, GAP_MS));
  });
  if (key && players.length && Date.now() - Date.parse((await setting("bans_at")) ?? "0") > 60 * 60_000) {
    const bans = await banCounts(players.map((p) => p.steam_id), key);
    for (const p of players) {
      const n = bans.get(p.steam_id);
      if (n === undefined || n === p.bans) continue;
      if (p.bans !== null && n > p.bans) happened.push(await note({ id: p.id, nick: p.nick, told: p.told }, "ban", String(n), String(p.bans), now));
      await sql`update tracker.players set bans = ${n} where id = ${p.id}`;
    }
    await saveSetting("bans_at", now.toISOString());
  }
  try { await notify(happened); } catch (e) { console.error((e as Error).message); problems.add("Бот Telegram не отвечает, уведомления не ушли"); }
  if (key && inRust) {
    const [a, b] = ((await setting("addr_stats")) ?? "0:0").split(":").map(Number);
    await saveSetting("addr_stats", `${a + withAddr}:${b + inRust}`);
  }
  await linkPlayers(problems, now);
  await checkRoles(now).catch((e) => console.error("roles", (e as Error).message));
  await saveSetting("problems", JSON.stringify([...problems]));
  await saveSetting("last_poll", now.toISOString());
  await sql`delete from tracker.login_fails where at < now() - interval '1 day'`;
  await sql`delete from tracker.profiles where at < now() - interval '7 days'`;
  await sql`delete from tracker.events where at < now() - interval '60 days'`;
  await sql`delete from tracker.shares where expires < now()`;
  for (const p of await sql`delete from tracker.players where idle_since < now() - interval '7 days' returning person`) await forget(p.person);
}

const stateOf = (st: Pick<Steam, "game" | "online" | "isPublic">) => (st.game === RUST ? "rust" : st.game ? "other" : st.online ? "online" : st.isPublic ? "offline" : "hidden");
async function rememberNicks(playerId: number, list: { nick: string; at: string | Date | null }[]) {
  for (const n of list) await sql`insert into tracker.nicks (player_id, nick, first, last) values (${playerId}, ${n.nick}, ${n.at}, ${n.at}) on conflict (player_id, nick) do update set first = least(tracker.nicks.first, excluded.first)`;
}

async function keepSession(playerId: number, addr: string, presence: string, key: string | undefined, now: Date): Promise<{ id: string; place: string; label: string }> {
  const [prev] = await sql`select * from tracker.sessions where player_id = ${playerId} order by last desc, id desc limit 1`;
  const fresh = prev && now.getTime() - prev.last.getTime() <= GAP_MS;
  let place = "rust", label = "";
  if (addr) {
    place = addr;
    label = await placeName(addr, key);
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
  const out = new Map<string, string>();
  for (const a of [...new Set(addrs.filter(Boolean))].slice(0, 12)) out.set(a, await placeName(a, key));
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
const one = async (u: User, id: unknown) => {
  const [p] = await sql`select * from tracker.players p where id = ${num(id)} and ${seenBy(u)}`;
  if (!p) throw new Bad("Игрок не найден", 404);
  return p;
};

// Где игрок сейчас: список сервера точнее, иначе то, что показал Steam
const hereSql = sql`(select json_build_object('label', label, 'place', place, 'start', start) from (
  (select n.name as label, n.addr as place, v.start, 0 as o from tracker.visits v join tracker.venues n on n.id = v.venue where v.person = p.person and v.stop is null and v.seen > now() - interval '10 minutes' order by v.start desc limit 1)
  union all select s.label, s.place, s.start, 1 from tracker.sessions s where s.id = p.session_id order by o limit 1) h)`;
const since = sql`case when p.person is null then p.created else least(p.created, now() - interval '88 days') end`;

// Сеансов бывают тысячи: серверы отдельным списком, сеанс — [номер сервера, начало и конец в секундах]
// deno-lint-ignore no-explicit-any
function pack(list: any[]) {
  const places: { place: string; label: string }[] = [], at = new Map<string, number>(), sessions: number[][] = [];
  for (const s of list) {
    const k = `${s.place}|${s.label}`;
    if (!at.has(k)) { at.set(k, places.length); places.push({ place: String(s.place), label: String(s.label) }); }
    sessions.push([at.get(k)!, Math.floor(+(s.start as Date) / 1000), Math.floor(+(s.last as Date) / 1000), ...(s.player_id ? [Number(s.player_id)] : [])]);
  }
  return { places, sessions };
}

async function profileOf(id: string, u: User | null) {
  if (!/^7656119\d{10}$/.test(id)) throw new Bad("Игрок не найден", 404);
  const [cached] = await sql`select data from tracker.profiles where steam_id = ${id} and at > now() - interval '10 minutes'`;
  let steam = cached?.data, problem = "", fresh: Awaited<ReturnType<typeof fullProfile>> | null = null;
  if (!steam) {
    try {
      steam = await fullProfile(id, await setting("steam_key"));
      fresh = steam;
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
  const [p] = await sql`select id, steam_id, nick, avatar, is_public, state, presence, session_id, created, checked, person, person_how, ${since} as since, ${hereSql} as here
    ${u ? sql`, (select json_build_object('grp', grp, 'note', note) from tracker.lists where player_id = p.id and user_id = ${u.id}) as mine, (select json_build_object('grp', grp, 'note', note) from tracker.lists where player_id = p.id and user_id is null) as common,
      exists (select 1 from tracker.alerts where player_id = p.id and user_id = ${u.id}) as alert` : sql``}
    from tracker.players p where steam_id = ${id} and idle_since is null ${u ? sql`and ${seenBy(u)}` : sql``}`;
  if (!p) {
    if (!steam) throw new Bad(problem, 502);
    return { now: new Date(), problem, steam, player: null, nicks: steam.nicks.map((n: { nick: string; at: string }) => ({ nick: n.nick, first: n.at })), places: [], sessions: [], days: [], mates: [], live: hasLive() };
  }
  if (steam) await rememberNicks(p.id, steam.nicks);
  // Подробности обновляем только сейчас, когда страницу открыли
  if (fresh) await record(p.id, fresh);
  const live = new Set<string>();
  if (p.person) await liveCheck(live, new Date(), p.id);
  problem ||= [...live][0] ?? "";
  Object.assign(p, (await sql`select person, person_how, ${since} as since, ${hereSql} as here from tracker.players p where id = ${p.id}`)[0]);
  const [nicks, list, log, mates] = await Promise.all([
    sql`select nick, min(first) as first from (select nick, first from tracker.nicks where player_id = ${p.id} union all select nick, first from tracker.people where id = ${p.person}) q group by nick order by min(first) desc nulls last limit 40`,
    sql`select place, label, start, last from tracker.timeline where player_id = ${p.id} order by last desc, start desc limit 20000`,
    sql`select day::text, base, data from tracker.stats_log where player_id = ${p.id} order by day desc limit 31`,
    sql`select steam_id as id, nick, avatar, first, last from tracker.mates where player_id = ${p.id} order by last desc limit 30`,
  ]);
  // Прирост за день: счётчики на конец дня минус счётчики на конец прошлого записанного дня
  const days = log.slice(0, 30).map((d, i) => {
    const from = log[i + 1]?.data ?? d.base;
    return { day: d.day, grown: Object.fromEntries(Object.entries(d.data as Record<string, number>).map(([k, v]) => [k, v - (from[k] ?? 0)]).filter(([, v]) => (v as number) > 0)) };
  });
  return { now: new Date(), problem, steam, player: p, nicks, ...pack(list), days, mates, live: hasLive() };
}

// Кто-то уже есть в базе: только вносим в список. Нового добавляем вместе с известными никами
async function addPlayer(st: Steam, list: string | null, grp: string) {
  let [p] = await sql`select id, idle_since from tracker.players where steam_id = ${st.id}`, added = false;
  const [had] = p ? await sql`select grp from tracker.lists where player_id = ${p.id} and user_id is not distinct from ${list}::bigint` : [];
  if (had) { if (grp && had.grp !== grp) await sql`update tracker.lists set grp = ${grp} where player_id = ${p.id} and user_id is not distinct from ${list}::bigint`; return { id: p.id, added, listed: false }; }
  const [{ all, mine }] = await sql`select (select count(*)::int from tracker.players where idle_since is null) as all, (select count(*)::int from tracker.lists where user_id = ${list}) as mine`;
  if (list && mine >= limits.mine) throw new Bad(`В своём списке можно держать до ${limits.mine} игроков`);
  if ((!p || p.idle_since) && all >= limits.all) throw new Bad(`Трекер уже записывает ${limits.all} игроков, это предел`);
  if (!p) {
    const nick = str(st.nick, 64) || st.id;
    [p] = await sql`insert into tracker.players (steam_id, nick, avatar, is_public) values (${st.id}, ${nick}, ${st.avatar}, ${st.isPublic}) on conflict (steam_id) do update set idle_since = null returning id`;
    const [known] = await sql`select data from tracker.profiles where steam_id = ${st.id}`;
    if (known) await rememberNicks(p.id, known.data.nicks);
    await sql`insert into tracker.nicks (player_id, nick) values (${p.id}, ${nick}) on conflict do nothing`;
    added = true;
  } else if (p.idle_since) { await sql`update tracker.players set idle_since = null, visits_at = null where id = ${p.id}`; added = true; }
  await sql`insert into tracker.lists (user_id, player_id, grp) values (${list}, ${p.id}, ${grp}) on conflict do nothing`;
  return { id: p.id, added, listed: true };
}

const onlyOwner = (u: User) => { if (!u.owner) throw new Bad("Это может только владелец трекера", 403); };
const ownerId = async () => (await sql`select id from tracker.users where owner`)[0].id as string;

const actions: Record<string, (a: Args, u: User) => Promise<unknown>> = {
  async overview(a, u) {
    const list = inList(listOf(u, a));
    const [players, recent, s, [n]] = await Promise.all([
      sql`select p.id, p.steam_id, p.nick, l.grp, exists (select 1 from tracker.alerts where player_id = p.id and user_id = ${u.id}) as alert, p.avatar, p.is_public, p.state, p.presence, p.checked, p.person, ${hereSql} as here, (select max(last) from tracker.timeline where player_id = p.id) as last_rust from tracker.players p join ${list} l on l.player_id = p.id`,
      sql`select id, player_id, place, label, start, last from tracker.timeline where last > now() - interval '7 days' and player_id in (select player_id from ${list} l) order by start`,
      sql`select k, v from tracker.settings where k in ('last_poll', 'problems', 'addr_stats', 'steam_key')`,
      sql`select count(*) filter (where user_id = ${u.id})::int as mine, count(*) filter (where user_id is null)::int as common from tracker.lists`,
    ]);
    const o = Object.fromEntries(s.map((x) => [x.k, x.v]));
    const [seen, total] = (o.addr_stats ?? "0:0").split(":").map(Number);
    return { now: new Date(), lastPoll: o.last_poll ?? null, problems: JSON.parse(o.problems ?? "[]"), hasKey: !!o.steam_key, live: hasLive(), addrSeen: seen, addrTotal: total, players, recent, scope: listOf(u, a) ? "mine" : "all", mine: n.mine, common: n.common, me: { name: u.name, owner: u.owner, tg: !!u.tg_id, spqr: !!u.discord_id, alerts: u.alerts, kinds: u.kinds } };
  },
  // Поиск: сначала свои игроки (и их старые ники), потом люди из Steam; кто сейчас в Rust, выше
  async search(a, u) {
    const q = str(a.q, 200);
    if (/^\d{17}$|steamcommunity\.com\//i.test(q)) return { open: (await resolveSteam(q)).id };
    if (q.length < 2) throw new Bad("Введите хотя бы 2 символа ника");
    const mine = await sql`select p.steam_id as id, p.nick, p.avatar, p.state, coalesce(${hereSql}->>'label', '') as label, (select string_agg(n.nick, ', ' order by n.first desc) from tracker.nicks n where n.player_id = p.id and n.nick <> p.nick) as aka
      from tracker.players p where ${seenBy(u)} and (strpos(lower(p.nick), lower(${q})) > 0 or exists (select 1 from tracker.nicks n where n.player_id = p.id and strpos(lower(n.nick), lower(${q})) > 0) or exists (select 1 from tracker.people n where n.id = p.person and strpos(lower(n.nick), lower(${q})) > 0)) order by p.nick limit 20`;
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
    return { mine, steam, problem };
  },
  profile: (a, u) => profileOf(str(a.id, 17), u),
  async follow(a, u) {
    const st = await resolveSteam(str(a.id, 200));
    const p = await addPlayer(st, listOf(u, a), str(a.grp, 40));
    if (p.added) {
      await rememberNicks(p.id, await aliases(st.id)); // даты смены ников нужны, чтобы найти его историю
      await findPerson(p.id).catch((e) => console.error(e));
      await poll(true);
    }
    return { id: st.id };
  },
  // Убрать из своего списка или из общего
  async unfollow(a, u) {
    const p = await one(u, a.id);
    await sql`delete from tracker.lists where player_id = ${p.id} and user_id is not distinct from ${listOf(u, a)}::bigint`;
    await tidy();
    return {};
  },
  // Весь свой список в общий. Заметки личные, их не переносим
  async share_list(_a, u) {
    const r = await sql`insert into tracker.lists (user_id, player_id, grp) select null, player_id, grp from tracker.lists where user_id = ${u.id} on conflict do nothing returning 1`;
    return { added: r.length };
  },
  async alert(a, u) {
    const p = await one(u, a.id);
    if (a.on === true) await sql`insert into tracker.alerts values (${u.id}, ${p.id}) on conflict do nothing`;
    else await sql`delete from tracker.alerts where user_id = ${u.id} and player_id = ${p.id}`;
    return {};
  },
  alerts: (a, u) => setAlerts(u, a),
  // Проба уведомлений: id пустой — выдуманный игрок
  async test_event(a, u) {
    onlyOwner(u);
    const kinds = (Array.isArray(a.kinds) ? a.kinds : []).filter((k) => KINDS.includes(k)).slice(0, 5), server = str(a.server, 100);
    if (!kinds.length) throw new Bad("Выберите событие");
    const p = a.id ? await one(u, a.id) : null, nick = p?.nick ?? "Тестовый игрок";
    return await testEvents(u, kinds.map((kind) => ({ kind, nick, steamId: p?.steam_id ?? "", text: kind === "nick" ? `${nick} 2` : kind === "ban" ? "1" : server })));
  },
  // Список ссылок или SteamID в один состав
  async follow_many(a, u) {
    const grp = str(a.grp, 40), list = [...new Set(str(a.list, 10_000).split(/[\s,;]+/).filter(Boolean))];
    if (!grp) throw new Bad("Назовите состав");
    if (!list.length) throw new Bad("Вставьте ссылки на профили Steam или SteamID");
    if (list.length > 40) throw new Bad("За один раз можно добавить не больше 40 игроков");
    const bad: string[] = [], found: Steam[] = [];
    await each(list, 4, async (one) => { try { found.push(await resolveSteam(one)); } catch { bad.push(one.slice(0, 80)); } });
    let added = 0, fresh = false;
    for (const st of found) {
      const p = await addPlayer(st, listOf(u, a), grp);
      if (p.listed) added++;
      if (p.added) { fresh = true; await rememberNicks(p.id, await aliases(st.id)); }
    }
    if (fresh) await poll(true);
    return { added, moved: found.length - added, bad };
  },
  // Где играли люди из трекера: для страницы серверов
  async servers(a, u) {
    const days = a.days === 30 ? 30 : 7;
    return { now: new Date(), days, ...pack(await sql`select player_id, place, label, start, last from tracker.timeline where last > now() - make_interval(days => ${days}) and label <> '' and player_id in (select player_id from ${inList(listOf(u, a))} l) order by start desc limit 20000`) };
  },
  // Кто из людей с таким же ником может быть этим игроком
  async guesses(a, u) {
    const p = await one(u, a.id), list = p.person ? [] : await guessesFor(p.id, a.again === true);
    return { list, linked: !!(await one(u, a.id)).person };
  },
  async link(a, u) {
    const p = await one(u, a.id), person = await personFrom(str(a.person, 300));
    if (!await link(p.id, person, "hand")) throw new Bad("Этот аккаунт уже привязан к другому игроку в трекере");
    return {};
  },
  async unlink(a, u) {
    const p = await one(u, a.id);
    await sql`update tracker.players set person_not = person, person = null, person_how = '', visits_at = now() where id = ${p.id}`;
    await sql`delete from tracker.profiles where steam_id = ${`guess:${p.id}`}`;
    await sql`delete from tracker.guesses where player_id = ${p.id}`;
    await forget(p.person);
    return {};
  },
  async leave_squad(a, u) { const p = await one(u, a.id); await sql`update tracker.lists set grp = '' where player_id = ${p.id} and user_id is not distinct from ${listOf(u, a)}::bigint`; return {}; },
  async squad(a, u) {
    const grp = str(a.name, 40);
    const members = await sql`select p.id, steam_id, nick, avatar, is_public, state, presence, person, checked, ${since} as since, ${hereSql} as here, (select max(last) from tracker.timeline where player_id = p.id) as last_rust from tracker.players p join ${inList(listOf(u, a))} l on l.player_id = p.id where l.grp = ${grp} order by nick`;
    if (!grp || !members.length) throw new Bad("В этом составе никого нет", 404);
    const sessions = await sql`select id, player_id, place, label, start, last from tracker.timeline where player_id in ${sql(members.map((m) => m.id))} and last > now() - interval '28 days' order by start`;
    return { now: new Date(), name: grp, members, sessions };
  },
  async events(a, u) {
    return await sql`select e.id, e.at, e.kind, e.text, e.was, p.nick, p.steam_id, p.avatar from tracker.events e join tracker.players p on p.id = e.player_id where e.player_id in (select player_id from ${inList(listOf(u, a))} l) order by e.at desc, e.id desc limit 200`;
  },
  async share(a) {
    const id = str(a.id, 17);
    if (!/^7656119\d{10}$/.test(id)) throw new Bad("Игрок не найден", 404);
    const token = random(16);
    await sql`insert into tracker.shares values (${await sha(token)}, ${id}, now() + interval '3 days')`;
    return { token };
  },
  async save(a, u) {
    const p = await one(u, a.id);
    await sql`update tracker.lists set grp = ${str(a.grp, 40)}, note = ${str(a.note, 2000)} where player_id = ${p.id} and user_id is not distinct from ${listOf(u, a)}::bigint`;
    return {};
  },
  async steam_key(a, u) {
    onlyOwner(u);
    const key = str(a.key, 64);
    if (!key) { await sql`delete from tracker.settings where k in ('steam_key', 'addr_stats')`; return {}; }
    if (!/^[0-9a-f]{32}$/i.test(key)) throw new Bad("Ключ Steam состоит из 32 символов: цифры и буквы от A до F");
    await checkKey(key);
    await sql`delete from tracker.profiles`;
    await saveSetting("steam_key", key);
    await poll(true);
    return {};
  },
  async password(a, u) { onlyOwner(u); await setPassword(str(a.password, 200)); return { token: await newToken(u.id) }; },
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
      await poll(false);
      return send({ ok: true });
    }
    const bot = req.headers.get("x-bot");
    if (bot) {
      if (!await fromBot(bot)) throw new Bad("Нет доступа", 401);
      if (a.action === "start") return send(await botStart(a));
      if (a.action === "stop") { await botStop(a); return send({}); }
      throw new Bad("Не найдено", 404);
    }
    if (a.action === "setup") { // один раз: владелец по одноразовой ссылке задаёт пароль
      await guard(ip);
      const code = await setting("setup_code");
      if (!code || !same(await sha(str(a.code, 100)), code)) { await failed(ip); throw new Bad("Ссылка для первого входа уже использована или неверна", 401); }
      await setPassword(str(a.password, 200));
      await sql`delete from tracker.settings where k = 'setup_code'`;
      return send({ token: await newToken(await ownerId()) });
    }
    if (a.action === "login") {
      await guard(ip);
      const [salt, hash] = ((await setting("password")) ?? ":").split(":");
      if (!hash) throw new Bad("Пароль ещё не задан. Откройте ссылку для первого входа", 401);
      if (!same(await passHash(str(a.password, 200), salt), hash)) { await failed(ip); throw new Bad("Неверный пароль", 401); }
      return send({ token: await newToken(await ownerId()) });
    }
    if (a.action === "shared") { // отчёт по временной ссылке: без пароля, без заметок и состава
      const [s] = await sql`select steam_id from tracker.shares where hash = ${await sha(str(a.token, 64))} and expires > now()`;
      if (!s) throw new Bad("Ссылка на отчёт больше не работает: она действует 3 дня", 404);
      return send(await profileOf(s.steam_id, null));
    }
    if (a.action === "tg_begin") return send(await begin(a, ip));
    if (a.action === "tg_code") return send(await byCode(a));
    if (a.action === "tg_open") return send(await byButton(a));
    if (a.action === "spqr") return send(await bySite(a, ip));
    const token = await sha(req.headers.get("x-token") ?? "");
    const [user] = await sql<(User & { off_since: Date | null })[]>`with t as (update tracker.tokens set used = now() where hash = ${token} returning user_id) select u.id, u.tg_id, u.discord_id, u.name, u.owner, u.alerts, u.kinds, u.off_since from t join tracker.users u on u.id = t.user_id`;
    const ok = user && !user.off_since ? user : null;
    if (user?.off_since) throw new Bad("Доступ закрыт: трекер открыт гражданам и сенаторам SPQR", 401);
    if (!ok) throw new Bad("Войдите заново", 401);
    if (a.action === "logout") { await sql`delete from tracker.tokens where hash = ${token}`; return send({}); }
    const run = typeof a.action === "string" && Object.hasOwn(actions, a.action) ? actions[a.action] : null;
    if (!run) throw new Bad("Не найдено", 404);
    return send(await run(a, ok));
  } catch (e) {
    if (e instanceof Bad) return send({ error: e.message }, e.code);
    console.error(e);
    return send({ error: "Внутренняя ошибка сервера" }, 500);
  }
});
