// Слежение: каждые 15 секунд решаем, на каком сервере игрок, и сразу сообщаем о входе и выходе.
import { Bad, saveSetting, setting, sql, str } from "./core.ts";
import { type Happened, note, once, tell } from "./events.ts";
import { findFull, forget, lastSeen, linkPlayers, liveCheck, type Site } from "./live.ts";
import { notify, quiet, sweep } from "./letters.ts";
import { checkRoles } from "./people.ts";
import { banCounts, each, pick, presenceOf, RUST, serversAt, type Steam, steamInfo } from "./steam.ts";

const SEC = 1000, MIN = 60 * SEC;
const GAP_MS = 7 * MIN; // если сам трекер молчал дольше, продолжать старый сеанс нельзя

// ---------- Где игрок ----------
// Что говорит Steam: адрес сервера; "menu" — в Rust, но не на сервере; "queue" — в очереди на сервер; "?" — в Rust, сервер не виден; "" — не в Rust; null — не знаем
export type Says = string | null;
// place: где игрок по нашему решению ("" — не на сервере, "rust" — на скрытом сервере), at: с какого времени (0 — перемен ещё не было).
// s и sAt: что говорил Steam и с какого времени, seen: показывал ли Steam сервер с запуска игры, wait: адрес пропал, ждём ещё одну проверку
export type Mark = { place: string; at: number; s: Says; sAt: number; seen: boolean; wait: boolean; pAt: number };
const isAddr = (s: Says): s is string => !!s && s.includes(":");

// Steam замечает вход и выход за секунды, список сервера отстаёт на минуту-две и ставит время с той же задержкой.
// Поэтому верим тому, кто сообщил о перемене последним, а опоздавшие сообщения о прошлом не слушаем
export function decide(prev: Mark | null, s: Says, bm: Site | null, now: number): Mark {
  const open = !!bm && !bm.stop;
  if (!prev) return { place: isAddr(s) ? s : open ? bm.addr : "", at: isAddr(s) || open ? now : 0, s, sAt: now, seen: isAddr(s), wait: false, pAt: 0 };
  const changed = s !== prev.s, m: Mark = { ...prev, s, sAt: changed ? now : prev.sAt, seen: isAddr(s) || (!!s && prev.seen) };
  const go = (place: string, at: number) => { m.place = place; m.at = at; };
  if (isAddr(s)) {
    m.wait = false;
    if (s !== m.place && (changed || now - m.at > 3 * MIN)) go(s, now);
  } else if (s === "?") {
    if (changed) m.wait = isAddr(prev.s) && !!m.place;
    else if (m.wait) { m.wait = false; if (m.place) go("", m.sAt); }
    // Списки серверов его знают, но сейчас нигде не видят: он в меню или ещё заходит, скрытый сервер не выдумываем
    else if (!m.place && !m.seen && !bm && now - m.sAt > 4 * MIN) go("rust", now);
  } else {
    m.wait = false;
    if (m.place && changed && !(s === null && open)) go("", now);
  }
  if (open && !m.wait && m.place !== bm.addr && (bm.start > m.at || m.place === "rust")) {
    if (isAddr(s) ? s === bm.addr : s === null || s === "?" || bm.start > m.sAt + 90 * SEC) go(bm.addr, bm.start);
  } else if (bm?.stop && m.place === bm.addr && bm.stop > m.at + (s === m.place ? 90 * SEC : 0)) go("", bm.stop);
  return m;
}

const MENU = /^(main menu|connecting|waiting|loading)/i, QUEUE = /queue/i;
const says = (st: Steam, presence: string): Says => st.game === RUST ? st.addr || (QUEUE.test(presence) ? "queue" : MENU.test(presence) ? "menu" : "?") : st.game || st.online ? "" : null;
export const stateOf = (st: Pick<Steam, "game" | "online" | "isPublic">) => (st.game === RUST ? "rust" : st.game ? "other" : st.online ? "online" : st.isPublic ? "offline" : "hidden");

// ---------- Быстрая проверка ----------
const turn = async (k: string, sec: number) => (await sql`insert into tracker.settings values (${k}, extract(epoch from now())::text)
  on conflict (k) do update set v = excluded.v where excluded.v::float - tracker.settings.v::float > ${sec} returning 1`).length > 0;

export async function poll(manual: boolean) {
  const problems = new Set<string>();
  const wait = 8, rest = manual ? 20 : 110;
  const slow = await turn("chores_started", rest);
  if (await turn("poll_started", wait)) {
    await pulse(problems, slow);
    await quiet().catch((e) => console.error("quiet", (e as Error).message));
  }
  if (slow) await chores(problems);
}

async function pulse(problems: Set<string>, slow: boolean) {
  const key = await setting("steam_key"), now = new Date(), t = now.getTime();
  const players = await sql`select id, steam_id, nick, avatar, is_public, state, presence, session_id, told, person, mark, title, title_since, title_min from tracker.players where idle_since is null`;
  if (!players.length) return void await saveSetting("last_poll", now.toISOString());
  let steam = new Map<string, Steam>();
  // Список серверов отвечает медленнее: ждём его не дольше 4 секунд, остальное увидит следующая проверка
  await Promise.all([
    steamInfo(players.map((p) => p.steam_id), key, problems).then((r) => { steam = r; }, (e) => { problems.add((e as Error).message); }),
    Promise.race([liveCheck(problems, now), new Promise((f) => setTimeout(f, 4 * SEC))]),
  ]);
  const sites = await lastSeen(now), happened: Happened[] = [], alive: string[] = [], open: string[] = [];
  let inRust = 0, withAddr = 0;
  await each([...players], 6, async (p) => {
    const st = steam.get(p.steam_id);
    if (!st) return; // Steam не ответил про игрока: ничего не меняем, сайт покажет, что данные старые
    alive.push(p.id);
    const prev = p.mark as Mark | null, nick = str(st.nick, 64) || p.nick;
    let presence = "", pAt = prev?.pAt ?? 0;
    if (st.game === RUST) {
      inRust++; if (st.addr) withAddr++;
      // Строку статуса спрашиваем, когда она решает, на сервере ли он, иначе изредка
      const fresh = t - pAt < (st.addr ? 2 * MIN : 25 * SEC) && !(!st.addr && (prev?.wait || !prev?.s || isAddr(prev.s)));
      presence = fresh ? p.presence : await presenceOf(p.steam_id);
      if (!fresh) pAt = t;
    }
    const s = says(st, presence), bm = p.person ? sites.get(String(p.person)) ?? null : null;
    const m = { ...decide(prev, s, bm, t), pAt };
    const state = m.place || s === "?" ? "rust" : s === "menu" || s === "queue" ? "menu" : stateOf(st);
    // Другая игра: начало знаем точно, только если застали сам запуск
    const title = st.game && st.game !== RUST ? st.title || "Другая игра" : "", other = title !== p.title;
    let session = p.session_id as string | null;
    if (m.place !== (prev?.place ?? "") || (m.place && !session)) session = await keepSession(p.id, m.place, session, m.at, key, now);
    if (session) open.push(session);
    if (!prev || prev.s !== s || prev.place !== m.place) await sql`insert into tracker.pulse values (${p.id}, ${now}, ${s}, ${presence}, ${bm ? sql.json(bm) : null}, ${m.place})`;
    if (!prev || Object.entries(m).some(([k, v]) => prev[k as keyof Mark] !== v) || state !== p.state || other || presence !== p.presence || session !== p.session_id || nick !== p.nick || (st.avatar && st.avatar !== p.avatar) || st.isPublic !== p.is_public)
      await sql`update tracker.players set nick = ${nick}, avatar = ${st.avatar || p.avatar}, is_public = ${st.isPublic}, state = ${state}, presence = ${presence}, title = ${title}, title_since = ${!title ? null : other ? now : p.title_since}, title_min = ${!!title && (other ? p.title === null : p.title_min)}, session_id = ${session}, mark = ${sql.json(m)}, checked = ${now} where id = ${p.id}`;
    if (slow || nick !== p.nick) await sql`insert into tracker.nicks (player_id, nick, first, last) values (${p.id}, ${nick}, ${now}, ${now}) on conflict (player_id, nick) do update set last = excluded.last`;
    if (prev && !prev.place && !prev.s && s) happened.push(...await once(p.id, nick, "launch", now));
    if (prev && prev.s !== "queue" && s === "queue") happened.push(...await once(p.id, nick, "queue", now));
    happened.push(...await tell({ id: p.id, nick: p.nick, told: p.told }, nick, m.place, () => placeName(m.place, key), new Date(Math.min(m.at || t, t))));
  });
  if (happened.length) { try { await notify(happened); } catch (e) { console.error((e as Error).message); problems.add("Бот Telegram не отвечает, уведомления не ушли"); } }
  if (open.length) await sql`update tracker.sessions set last = greatest(last, ${now}) where id = any(${open}::bigint[])`;
  if (alive.length) await sql`update tracker.players set checked = ${now} where id = any(${alive}::bigint[])`;
  await saveSetting("last_poll", now.toISOString());
  if (slow && key && inRust) {
    const [a, b] = ((await setting("addr_stats")) ?? "0:0").split(":").map(Number);
    await saveSetting("addr_stats", `${a + withAddr}:${b + inRust}`);
  }
}

// Перешёл на другое место: прошлый сеанс закрываем временем перехода, новый начинаем
async function keepSession(playerId: string, place: string, was: string | null, at: number, key: string | undefined, now: Date): Promise<string | null> {
  const when = new Date(Math.min(at, now.getTime()));
  if (was) await sql`update tracker.sessions set last = greatest(start, least(last, ${when})) where id = ${was}`;
  if (!place) return null;
  const [added] = await sql`insert into tracker.sessions (player_id, place, label, start, last) values (${playerId}, ${place}, ${place === "rust" ? "" : await placeName(place, key)},
    greatest(${when}::timestamptz, ${new Date(now.getTime() - GAP_MS)}::timestamptz, (select max(last) from tracker.sessions where player_id = ${playerId} and place <> 'hours')), ${now}) returning id`;
  return added.id;
}

// ---------- То, что не спешит: раз в 2 минуты ----------
async function chores(problems: Set<string>) {
  await sweep().catch((e) => console.error("sweep", (e as Error).message));
  const now = new Date(), key = await setting("steam_key");
  await findFull(problems, now);
  const players = await sql`select id, steam_id, nick, told, bans from tracker.players where idle_since is null`;
  if (key && players.length && Date.now() - Date.parse((await setting("bans_at")) ?? "0") > 60 * MIN) {
    const bans = await banCounts(players.map((p) => p.steam_id), key), happened: Happened[] = [];
    for (const p of players) {
      const n = bans.get(p.steam_id);
      if (n === undefined || n === p.bans) continue;
      if (p.bans !== null && n > p.bans) happened.push(await note({ id: p.id, nick: p.nick, told: p.told }, "ban", String(n), String(p.bans), now));
      await sql`update tracker.players set bans = ${n} where id = ${p.id}`;
    }
    await saveSetting("bans_at", now.toISOString());
    await notify(happened).catch((e) => { console.error((e as Error).message); problems.add("Бот Telegram не отвечает, уведомления не ушли"); });
  }
  await linkPlayers(problems, now);
  await checkRoles(now).catch((e) => console.error("roles", (e as Error).message));
  await saveSetting("problems", JSON.stringify([...problems]));
  await sql`delete from tracker.tokens where used < now() - interval '30 days'`;
  await sql`delete from tracker.login_fails where at < now() - interval '1 day'`;
  await sql`delete from tracker.profiles where at < now() - interval '7 days'`;
  await sql`delete from tracker.events where at < now() - interval '60 days'`;
  await sql`delete from tracker.sent where at < now() - interval '60 days'`;
  await sql`delete from tracker.pulse where at < now() - interval '3 days'`;
  await sql`delete from tracker.shares where expires < now()`;
  for (const p of await sql`delete from tracker.players where idle_since < now() - interval '7 days' returning person`) await forget(p.person);
}

// ---------- Названия серверов ----------
// Понятные названия для набора адресов; за один раз спрашиваем у Steam не больше 12 новых
export async function labels(addrs: string[], key?: string) {
  const out = new Map<string, string>();
  for (const a of [...new Set(addrs.filter(Boolean))].slice(0, 12)) out.set(a, await placeName(a, key));
  return (a: string) => (a ? out.get(a) ?? a : "");
}
export async function placeName(addr: string, key?: string) {
  if (!isAddr(addr)) return "";
  const [known] = await sql`select name, checked < now() - interval '1 day' as old from tracker.places where addr = ${addr}`;
  if (known && !known.old) return String(known.name || addr);
  const [ip, port] = addr.split(":");
  let name = String(known?.name ?? "");
  if (key) { try { name = pick(await serversAt(ip, key), Number(port))?.name ?? name; } catch (e) { if (!(e instanceof Bad)) throw e; /* покажем адрес */ } }
  name ||= (await sql`select name from tracker.venues where addr = ${addr} limit 1`)[0]?.name ?? "";
  await sql`insert into tracker.places (addr, name) values (${addr}, ${name}) on conflict (addr) do update set name = excluded.name, checked = now()`;
  return name || addr;
}
