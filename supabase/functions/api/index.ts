// Трекер игроков Rust: поиск и профили игроков, данные для сайта, проверка по расписанию.
import { type Args, Bad, num, random, same, saveSetting, setting, sha, sql, str } from "./core.ts";
import { record } from "./deep.ts";
import { findPerson, forget, guessesFor, hasLive, link, liveCheck, personFrom } from "./live.ts";
import { KINDS } from "./events.ts";
import { eraseAbout, hush, renameTeam, setAlerts, testEvents, watched, watchTeam } from "./letters.ts";
import { labels, poll, stateOf } from "./watch.ts";
import { botStop, bySite, fromBot, inList, limits, listOf, noClan, notOurs, seenBy, tidy, type User } from "./people.ts";
import { listServers, oneServer, serverOnline, serverPeople } from "./servers.ts";
import { aliases, checkKey, each, fullProfile, resolveSteam, searchSteam, type Steam, steamInfo } from "./steam.ts";

const SITE = "https://smithmaksss-cmyk.github.io";

async function rememberNicks(playerId: number, list: { nick: string; at: string | Date | null }[]) {
  for (const n of list) await sql`insert into tracker.nicks (player_id, nick, first, last) values (${playerId}, ${n.nick}, ${n.at}, ${n.at}) on conflict (player_id, nick) do update set first = least(tracker.nicks.first, excluded.first)`;
}

// ---------- Действия сайта ----------
const one = async (u: User, id: unknown) => {
  const [p] = await sql`select * from tracker.players p where id = ${num(id)} and ${seenBy(u)}`;
  if (!p) throw new Bad("Игрок не найден", 404);
  return p;
};

// Где игрок сейчас. Список сервера знает, когда он зашёл на самом деле, но, если Steam показал уже другой сервер, верим Steam
const hereSql = sql`(select json_build_object('label', label, 'place', place, 'start', start) from (
  (select n.name as label, n.addr as place, v.start, case when exists (select 1 from tracker.sessions s where s.id = p.session_id and s.place like '%:%' and s.place <> n.addr) then 2 else 0 end as o
    from tracker.visits v join tracker.venues n on n.id = v.venue where v.person = p.person and v.stop is null and v.seen > now() - interval '10 minutes' order by v.start desc limit 1)
  union all select s.label, s.place, s.start, 1 from tracker.sessions s where s.id = p.session_id order by o limit 1) h)`;
// Последний сервер, с которого он вышел: показываем, когда нынешний сервер не виден
const wasSql = sql`(select json_build_object('label', n.name, 'place', n.addr, 'stop', v.stop) from tracker.visits v join tracker.venues n on n.id = v.venue where v.person = p.person and n.name <> '' and v.stop > now() - interval '2 days' order by v.stop desc limit 1)`;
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

// Названия серверов для него и друзей. Чей сервер Steam скрыл, но он есть в трекере, берём из списков серверов
// deno-lint-ignore no-explicit-any
async function withFriends(steam: any, here: string | null, u: User | null) {
  type Friend = { id: string; addr: string; label?: string };
  const free = new Set((await sql`select x.steam_id from unnest(${steam.friends.map((f: Friend) => f.id)}::text[]) x(steam_id) where ${noClan(u)}`).map((x) => x.steam_id));
  steam = { ...steam, friends: steam.friends.filter((f: Friend) => free.has(f.id)) };
  const hid = steam.friends.filter((f: Friend) => !f.addr).map((f: Friend) => f.id), known = new Map<string, Friend>();
  if (hid.length) for (const x of await sql`select steam_id, ${hereSql} as here from tracker.players p where steam_id = any(${hid}::text[]) and idle_since is null and state = 'rust'`) if (x.here?.label) known.set(x.steam_id, { id: x.steam_id, addr: x.here.place, label: x.here.label });
  const mine = steam.addr || (here?.includes(":") ? here : ""), all: Friend[] = steam.friends.map((f: Friend) => ({ ...f, ...known.get(f.id) }));
  const label = await labels([steam.addr, ...all.filter((f) => !f.label).map((f) => f.addr)], await setting("steam_key"));
  return { ...steam, label: label(steam.addr), friends: all.map((f) => ({ ...f, label: f.label ?? label(f.addr), near: !!mine && f.addr === mine })).sort((a, b) => Number(b.near) - Number(a.near) || Number(!!b.addr) - Number(!!a.addr)).slice(0, 40) };
}

async function profileOf(id: string, u: User | null) {
  if (!/^7656119\d{10}$/.test(id)) throw new Bad("Игрок не найден", 404);
  if (u) await notOurs(u, id);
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
  if (steam) steam = { ...steam, state: stateOf(steam) };
  const [p] = await sql`select id, steam_id, nick, avatar, is_public, state, presence, title, title_since, title_min, session_id, created, checked, person, person_how, ${since} as since, ${hereSql} as here, ${wasSql} as was
    ${u ? sql`, (select json_build_object('grp', grp, 'note', note) from tracker.lists where player_id = p.id and user_id = ${u.id}) as mine, (select json_build_object('grp', grp, 'note', note) from tracker.lists where player_id = p.id and user_id is null) as common,
      exists (select 1 from tracker.alerts where player_id = p.id and user_id = ${u.id}) as alert` : sql``}
    from tracker.players p where steam_id = ${id} and idle_since is null ${u ? sql`and ${seenBy(u)}` : sql``}`;
  if (!p) {
    if (!steam) throw new Bad(problem, 502);
    return { now: new Date(), problem, steam: await withFriends(steam, null, u), player: null, nicks: steam.nicks.map((n: { nick: string; at: string }) => ({ nick: n.nick, first: n.at })), places: [], sessions: [], days: [], mates: [], live: hasLive() };
  }
  if (steam) await rememberNicks(p.id, steam.nicks);
  // Подробности обновляем только сейчас, когда страницу открыли
  if (fresh) await record(p.id, fresh);
  const live = new Set<string>();
  if (p.person) await liveCheck(live, new Date(), p.id);
  problem ||= [...live][0] ?? "";
  Object.assign(p, (await sql`select person, person_how, ${since} as since, ${hereSql} as here, ${wasSql} as was from tracker.players p where id = ${p.id}`)[0]);
  const [nicks, list, log, mates] = await Promise.all([
    sql`select nick, min(first) as first from (select nick, first from tracker.nicks where player_id = ${p.id} union all select nick, first from tracker.people where id = ${p.person}) q group by nick order by min(first) desc nulls last limit 40`,
    sql`select place, label, start, last from tracker.timeline where player_id = ${p.id} order by last desc, start desc limit 20000`,
    sql`select day::text, base, data from tracker.stats_log where player_id = ${p.id} order by day desc limit 31`,
    sql`select steam_id as id, nick, avatar, first, last from tracker.mates x where player_id = ${p.id} and ${noClan(u)} order by last desc limit 30`,
  ]);
  // Прирост за день: счётчики на конец дня минус счётчики на конец прошлого записанного дня
  const days = log.slice(0, 30).map((d, i) => {
    const from = log[i + 1]?.data ?? d.base;
    return { day: d.day, grown: Object.fromEntries(Object.entries(d.data as Record<string, number>).map(([k, v]) => [k, v - (from[k] ?? 0)]).filter(([, v]) => (v as number) > 0)) };
  });
  return { now: new Date(), problem, steam: steam && await withFriends(steam, p.state === "rust" ? p.here?.place : null, u), player: p, nicks, ...pack(list), days, mates, live: hasLive() };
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

const actions: Record<string, (a: Args, u: User) => Promise<unknown>> = {
  async overview(a, u) {
    const list = inList(listOf(u, a), u);
    const [players, recent, s, [n]] = await Promise.all([
      sql`select p.id, p.steam_id, p.nick, l.grp, exists (select 1 from tracker.alerts where player_id = p.id and user_id = ${u.id}) as alert, exists (select 1 from tracker.lists where player_id = p.id and user_id is null) as common, p.avatar, p.is_public, p.state, p.presence, p.title, p.title_since, p.title_min, p.checked, p.person, ${hereSql} as here, ${wasSql} as was, (select max(last) from tracker.timeline where player_id = p.id) as last_rust from tracker.players p join ${list} l on l.player_id = p.id`,
      sql`select id, player_id, place, label, start, last from tracker.timeline where last > now() - interval '7 days' and player_id in (select player_id from ${list} l) order by start`,
      sql`select k, v from tracker.settings where k in ('last_poll', 'problems', 'addr_stats', 'steam_key')`,
      sql`select (select count(*)::int from ${inList(u.id, u)} l) as mine, (select count(*)::int from ${inList(null, u)} l) as common`,
    ]);
    const o = Object.fromEntries(s.map((x) => [x.k, x.v]));
    const [seen, total] = (o.addr_stats ?? "0:0").split(":").map(Number);
    return { now: new Date(), lastPoll: o.last_poll ?? null, problems: JSON.parse(o.problems ?? "[]"), hasKey: !!o.steam_key, live: hasLive(), addrSeen: seen, addrTotal: total, players, recent, watched: await watched(u, a), scope: listOf(u, a) ? "mine" : "all", mine: n.mine, common: n.common, me: { name: u.name, owner: u.owner, senior: u.owner || u.senior, tg: !!u.tg_id, alerts: u.alerts, discord: u.discord, kinds: u.kinds } };
  },
  // Поиск: сначала свои игроки (и их старые ники), потом люди из Steam; кто сейчас в Rust, выше
  async search(a, u) {
    const q = str(a.q, 200);
    if (/^\d{17}$|steamcommunity\.com\//i.test(q)) return { open: (await resolveSteam(q)).id };
    if (q.length < 2) throw new Bad("Введите хотя бы 2 символа ника");
    const mine = await sql`select p.steam_id as id, p.nick, p.avatar, p.state, ${hereSql} as here, ${wasSql} as was, (select string_agg(n.nick, ', ' order by n.first desc) from tracker.nicks n where n.player_id = p.id and n.nick <> p.nick) as aka
      from tracker.players p where ${seenBy(u)} and (strpos(lower(p.nick), lower(${q})) > 0 or exists (select 1 from tracker.nicks n where n.player_id = p.id and strpos(lower(n.nick), lower(${q})) > 0) or exists (select 1 from tracker.people n where n.id = p.person and strpos(lower(n.nick), lower(${q})) > 0)) order by p.nick limit 20`;
    const own = new Set(mine.map((p) => p.id));
    let found: Awaited<ReturnType<typeof searchSteam>> = [], problem = "";
    try { found = (await searchSteam(q)).filter((p) => !own.has(p.id)); } catch (e) { problem = (e as Error).message; }
    const all = found.length, free = new Set((await sql`select x.steam_id from unnest(${found.map((p) => p.id)}::text[]) x(steam_id) where ${noClan(u)}`).map((x) => x.steam_id));
    found = found.filter((p) => free.has(p.id));
    const key = await setting("steam_key");
    const live = await steamInfo(found.map((p) => p.id), key, new Set()).catch(() => new Map<string, Steam>());
    const label = await labels([...live.values()].map((s) => s.addr), key);
    const steam = found.map((p) => {
      const st = live.get(p.id);
      return { ...p, state: st ? stateOf(st) : "new", title: st?.title ?? "", label: label(st?.addr ?? "") };
    }).sort((x, y) => Number(y.state === "rust") - Number(x.state === "rust"));
    return { mine, steam, problem, clan: all - found.length };
  },
  profile: (a, u) => profileOf(str(a.id, 17), u),
  async follow(a, u) {
    const st = await resolveSteam(str(a.id, 200));
    await notOurs(u, st.id);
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
    await eraseAbout(p.id);
    return {};
  },
  // Свой список в общий, весь или только отмеченных. Заметки личные, их не переносим
  async share_list(a, u) {
    const ids = Array.isArray(a.ids) ? a.ids.map(num).filter(Boolean) : null;
    const r = await sql`insert into tracker.lists (user_id, player_id, grp) select null, player_id, grp from tracker.lists where user_id = ${u.id} ${ids ? sql`and player_id = any(${ids}::bigint[])` : sql``} on conflict do nothing returning 1`;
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
    const kinds = (Array.isArray(a.kinds) ? a.kinds : []).filter((k) => KINDS.includes(k)).slice(0, 7), server = str(a.server, 100);
    if (!kinds.length) throw new Bad("Выберите событие");
    const p = a.id ? await one(u, a.id) : null, nick = p?.nick ?? "Тестовый игрок";
const count = Math.min(5, num(a.count)), names = [nick, "Второй", "Третий", "Четвёртый", "Пятый"].slice(0, count).join(", ");
    return await testEvents(u, kinds.map((kind) => ({ playerId: p?.id ?? "", nick, kind: kind as "join", text: kind === "nick" ? `${nick} 2` : ["join", "leave", "move"].includes(kind) ? server : "", was: "", at: new Date() })), p?.steam_id ?? "", a.tg === true, a.discord === true,
      a.team ? { g: str(a.team, 40), on: count, of: 5, names, ids: count && p ? [p.id] : [] } : null);
  },
  // Список ссылок или SteamID в одну команду
  async follow_many(a, u) {
    const grp = str(a.grp, 40), list = [...new Set(str(a.list, 10_000).split(/[\s,;]+/).filter(Boolean))];
    if (!grp) throw new Bad("Назовите команду");
    if (!list.length) throw new Bad("Отметьте игроков или вставьте ссылки на профили Steam");
    if (list.length > 40) throw new Bad("За один раз можно добавить не больше 40 игроков");
    const bad: string[] = [], found: Steam[] = [];
    await each(list, 4, async (one) => { try { found.push(await resolveSteam(one)); } catch { bad.push(one.slice(0, 80)); } });
    let added = 0, fresh = false, clan = 0;
    for (const st of found) {
      try { await notOurs(u, st.id); } catch { clan++; continue; }
      const p = await addPlayer(st, listOf(u, a), grp);
      if (p.listed) added++;
      if (p.added) { fresh = true; await rememberNicks(p.id, await aliases(st.id)); }
    }
    if (fresh) await poll(true);
    return { added, moved: found.length - added - clan, bad, clan };
  },
  servers: (a, u) => listServers(a, u),
  server: (a, u) => oneServer(a, u),
  server_online: (a) => serverOnline(a),
  server_people: (a, u) => serverPeople(a, u),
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
  watch_team: (a, u) => watchTeam(u, a),
  rename_team: (a, u) => renameTeam(u, a),
  // Свою команду сделать общей вместе со всеми игроками. Без sure только отвечаем, что изменится
  async share_team(a, u) {
    const grp = str(a.name, 40), mine = sql`user_id = ${u.id} and grp = ${grp}`;
    const l = await sql`select p.nick, m.note <> '' as noted, coalesce(c.grp, '') as other from (select * from tracker.lists where ${mine}) m join tracker.players p on p.id = m.player_id
      left join tracker.lists c on c.player_id = m.player_id and c.user_id is null order by p.nick`;
    if (!grp || !l.length) throw new Bad("В этой команде никого нет", 404);
    if (a.sure !== true) return { count: l.length, noted: l.filter((x) => x.noted).length, busy: l.filter((x) => x.other && x.other !== grp).map((x) => ({ nick: x.nick, grp: x.other })),
      same: (await sql`select 1 from tracker.lists where user_id is null and grp = ${grp} limit 1`).length > 0 };
    await sql.begin(async (t) => {
      await t`insert into tracker.lists (user_id, player_id, grp) select null, player_id, grp from tracker.lists where ${mine} on conflict (user_id, player_id) do update set grp = excluded.grp`;
      await t`insert into tracker.team_watch select user_id, true, grp from tracker.team_watch where ${mine} and not common on conflict do nothing`;
      await t`delete from tracker.team_watch where ${mine} and not common`;
      // Личная заметка видна только в своём списке, поэтому игрок с ней остаётся и там
      await t`delete from tracker.lists where ${mine} and note = ''`;
      await t`update tracker.lists set grp = '' where ${mine}`;
    });
    await tidy();
    return {};
  },
  async squad(a, u) {
    const grp = str(a.name, 40);
    const members = await sql`select p.id, steam_id, nick, avatar, is_public, state, presence, title, title_since, title_min, person, checked, ${since} as since, ${hereSql} as here, ${wasSql} as was, (select max(last) from tracker.timeline where player_id = p.id) as last_rust from tracker.players p join ${inList(listOf(u, a), u)} l on l.player_id = p.id where l.grp = ${grp} order by nick`;
    if (!grp || !members.length) throw new Bad("В этой команде никого нет", 404);
    const sessions = await sql`select id, player_id, place, label, start, last from tracker.timeline where player_id in ${sql(members.map((m) => m.id))} and last > now() - interval '28 days' order by start`;
    return { now: new Date(), name: grp, watched: (await watched(u, a)).includes(grp), members, sessions };
  },
  async events(a, u) {
    return await sql`select e.id, e.at, e.kind, e.text, e.was, case when e.kind in ('join', 'leave', 'move') and e.text <> '' then coalesce((select addr from tracker.venues where name = e.text and addr <> '' limit 1), (select addr from tracker.places where name = e.text limit 1)) end as place, p.nick, p.steam_id, p.avatar from tracker.events e join tracker.players p on p.id = e.player_id where e.player_id in (select player_id from ${inList(listOf(u, a), u)} l) order by e.at desc, e.id desc limit 200`;
  },
  async share(a, u) {
    const id = str(a.id, 17);
    if (!/^7656119\d{10}$/.test(id)) throw new Bad("Игрок не найден", 404);
    await notOurs(u, id);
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
      if (a.action === "stop") { await botStop(a); return send({}); }
      if (a.action === "quiet") { hush(); return send({}); }
      throw new Bad("Не найдено", 404);
    }
    if (a.action === "shared") { // отчёт по временной ссылке: без пароля, без заметок и команды
      const [s] = await sql`select steam_id from tracker.shares where hash = ${await sha(str(a.token, 64))} and expires > now()`;
      if (!s) throw new Bad("Ссылка на отчёт больше не работает: она действует 3 дня", 404);
      return send(await profileOf(s.steam_id, null));
    }
    if (a.action === "spqr") return send(await bySite(a, ip));
    const token = await sha(req.headers.get("x-token") ?? "");
    const [user] = await sql<(User & { off_since: Date | null })[]>`with t as (update tracker.tokens set used = now() where hash = ${token} returning user_id) select u.id, u.tg_id, u.discord_id, u.name, u.owner, u.senior, u.alerts, u.discord, u.kinds, u.off_since from t join tracker.users u on u.id = t.user_id`;
    const ok = user && !user.off_since ? user : null;
    if (user?.off_since) throw new Bad("Доступ закрыт: трекер открыт гражданам и сенаторам SPQR", 401);
    if (!ok) throw new Bad("Войдите заново", 401);
    if (a.action === "logout") { await sql`delete from tracker.tokens where hash = ${token}`; return send({}); }
    const run = typeof a.action === "string" && Object.hasOwn(actions, a.action) ? actions[a.action] : null;
    if (!run) throw new Bad("Не найдено", 404);
    const out = await run(a, ok);
    if (["alert", "watch_team", "rename_team"].includes(a.action as string)) hush();
    return send(out);
  } catch (e) {
    if (e instanceof Bad) return send({ error: e.message }, e.code);
    console.error(e);
    return send({ error: "Внутренняя ошибка сервера" }, 500);
  }
});
