// Трекер игроков Rust: вход, данные для сайта и проверка игроков по расписанию.
import postgres from "npm:postgres@3.4.5";

const SITE = "https://smithmaksss-cmyk.github.io";
const STEAM_API = "https://api.steampowered.com";
const COMMUNITY = "https://steamcommunity.com";
const RUST = "252490";
const GAP_MS = 7 * 60_000; // проверки идут раз в 2 минуты; короткий пропуск сеанс не рвёт

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3, idle_timeout: 20 });

class Bad extends Error { constructor(m: string, public code = 400) { super(m); } }
type Args = Record<string, unknown>;
const str = (v: unknown, max: number) => (typeof v === "string" ? v : "").replace(/\u0000/g, "").trim().slice(0, max);
const num = (v: unknown) => (Number.isSafeInteger(Number(v)) ? Number(v) : 0);

// ---------- Настройки и вход ----------
async function setting(k: string) { return (await sql`select v from tracker.settings where k = ${k}`)[0]?.v as string | undefined; }
async function saveSetting(k: string, v: string) { await sql`insert into tracker.settings values (${k}, ${v}) on conflict (k) do update set v = excluded.v`; }

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
const enc = new TextEncoder();
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const random = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));
async function passHash(password: string, salt: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 210_000 }, key, 256));
}
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function newToken() {
  const token = random(32);
  await sql`insert into tracker.tokens (hash) values (${await sha(token)})`;
  return token;
}
async function setPassword(password: string) {
  if (password.length < 10) throw new Bad("Пароль должен быть не короче 10 символов");
  const salt = random(16);
  await saveSetting("password", `${salt}:${await passHash(password, salt)}`);
  await sql`delete from tracker.tokens`;
}
async function guard(ip: string) {
  const [f] = await sql`select count(*) filter (where ip = ${ip} and at > now() - interval '15 minutes')::int as mine,
    count(*) filter (where at > now() - interval '1 hour')::int as total from tracker.login_fails`;
  if (f.mine >= 8 || f.total >= 200) throw new Bad("Слишком много попыток. Подождите 15 минут", 429);
}
const failed = (ip: string) => sql`insert into tracker.login_fails (ip) values (${ip})`;

// ---------- Steam ----------
type Steam = { id: string; nick: string; avatar: string; isPublic: boolean; online: boolean; game: string; addr: string };

async function load(url: string) {
  let r: Response;
  try { r = await fetch(url, { headers: { "accept-language": "en" }, signal: AbortSignal.timeout(12_000) }); } catch { throw new Bad("Нет связи со Steam", 502); }
  if (r.status === 401 || r.status === 403) throw new Bad("Steam не принял ключ. Проверьте его в настройках", 502);
  if (r.status === 429) throw new Bad("Steam просит подождать: слишком много запросов", 502);
  if (!r.ok) throw new Bad(`Steam ответил ошибкой ${r.status}`, 502);
  return r.text();
}
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
const tag = (xml: string, t: string) => {
  const m = new RegExp(`<${t}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))`).exec(xml);
  return m?.[1] !== undefined ? m[1].trim() : unxml(m?.[2] ?? "").trim();
};
const addrOf = (a: unknown) => (typeof a === "string" && /^\d+\.\d+\.\d+\.\d+:\d+$/.test(a) && !a.startsWith("0.0.0.0") && !a.endsWith(":0") ? a : "");
const picture = (u: unknown) => (typeof u === "string" && /^https:\/\/avatars\.[a-z.]*(steamstatic\.com|akamaihd\.net)\//.test(u) ? u : "");

function fromXml(xml: string): Steam | null {
  const id = tag(xml, "steamID64");
  if (!id) return null;
  const state = tag(xml, "onlineState");
  return {
    id, nick: tag(xml, "steamID"), avatar: picture(tag(xml, "avatarMedium")), isPublic: tag(xml, "privacyState") === "public",
    online: state !== "offline", game: state === "in-game" ? /\/app\/(\d+)/.exec(xml.slice(xml.indexOf("<inGameInfo>")))?.[1] ?? "other" : "", addr: addrOf(tag(xml, "inGameServerIP")),
  };
}
async function each<T>(list: T[], workers: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(workers, list.length) }, async () => { while (i < list.length) await fn(list[i++]); }));
}
async function steamInfo(ids: string[], key: string | undefined, problems: Set<string>) {
  const out = new Map<string, Steam>();
  if (key) {
    for (let i = 0; i < ids.length; i += 100) {
      const data = JSON.parse(await load(`${STEAM_API}/ISteamUser/GetPlayerSummaries/v2/?key=${key}&steamids=${ids.slice(i, i + 100).join(",")}`));
      for (const p of data.response?.players ?? []) {
        out.set(p.steamid, { id: p.steamid, nick: String(p.personaname ?? ""), avatar: picture(p.avatarmedium), isPublic: p.communityvisibilitystate === 3, online: p.personastate > 0, game: p.gameid ? String(p.gameid) : "", addr: addrOf(p.gameserverip) });
      }
    }
    return out;
  }
  await each(ids, 4, async (id) => {
    try { const p = fromXml(await load(`${COMMUNITY}/profiles/${id}/?xml=1`)); if (p) out.set(id, p); } catch (e) { problems.add((e as Error).message); }
  });
  return out;
}
// Строка статуса из мини-профиля: «Main menu», «Connecting to a server», «Exploring a monument»
async function presenceOf(id: string) {
  try { return str(JSON.parse(await load(`${COMMUNITY}/miniprofile/${BigInt(id) - 76561197960265728n}/json/`)).in_game?.rich_presence, 120); } catch { return ""; }
}
async function serversAt(ip: string, key: string) {
  const r = JSON.parse(await load(`${STEAM_API}/IGameServersService/GetServerList/v1/?key=${key}&limit=50&filter=${encodeURIComponent(`\\appid\\${RUST}\\gameaddr\\${ip}`)}`));
  return (r.response?.servers ?? []) as { addr: string; gameport: number; name: string; players: number; max_players: number }[];
}
const pick = (list: Awaited<ReturnType<typeof serversAt>>, port: number) => list.find((s) => s.gameport === port) ?? list.find((s) => s.addr.endsWith(`:${port}`));

async function resolveSteam(input: string) {
  const id = /(?:^|\/profiles\/)(7656119\d{10})(?:\D|$)/.exec(input)?.[1];
  const name = id ? null : /steamcommunity\.com\/id\/([\w-]+)/i.exec(input)?.[1];
  if (!id && !name) throw new Bad("Нужна ссылка на профиль Steam или SteamID из 17 цифр");
  const p = fromXml(await load(id ? `${COMMUNITY}/profiles/${id}/?xml=1` : `${COMMUNITY}/id/${name}/?xml=1`));
  if (!p) throw new Bad("Steam не нашёл такой профиль");
  return p;
}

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

  const players = await sql`select * from tracker.players`;
  let steam = new Map<string, Steam>();
  if (players.length) { try { steam = await steamInfo(players.map((p) => p.steam_id), key, problems); } catch (e) { problems.add((e as Error).message); } }

  let inRust = 0, withAddr = 0;
  await each([...players], 4, async (p) => {
    const st = steam.get(p.steam_id);
    if (!st) return; // Steam не ответил про игрока: ничего не меняем, сайт покажет, что данные старые
    const nick = str(st.nick, 64) || p.nick;
    await sql`insert into tracker.nicks (player_id, nick, first, last) values (${p.id}, ${nick}, ${now}, ${now}) on conflict (player_id, nick) do update set last = excluded.last`;
    let state = st.game === RUST ? "rust" : st.game ? "other" : st.online ? "online" : st.isPublic ? "offline" : "hidden";
    let presence = "", session: number | null = null;
    if (state === "rust") {
      inRust++;
      presence = await presenceOf(p.steam_id);
      if (st.addr) withAddr++;
      if (presence === "Main menu" && !st.addr) state = "menu";
      else session = await keepSession(p.id, st.addr, presence, servers as unknown as Args[], key, now);
    }
    await sql`update tracker.players set nick = ${nick}, avatar = ${st.avatar || p.avatar}, is_public = ${st.isPublic}, state = ${state}, presence = ${presence}, session_id = ${session}, checked = ${now} where id = ${p.id}`;
  });
  if (key && inRust) {
    const [a, b] = ((await setting("addr_stats")) ?? "0:0").split(":").map(Number);
    await saveSetting("addr_stats", `${a + withAddr}:${b + inRust}`);
  }
  await saveSetting("problems", JSON.stringify([...problems]));
  await saveSetting("last_poll", now.toISOString());
  await sql`delete from tracker.login_fails where at < now() - interval '1 day'`;
}

async function keepSession(playerId: number, addr: string, presence: string, servers: Args[], key: string | undefined, now: Date): Promise<number> {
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
  if (fresh && (prev.place === place || (!addr && !presence.startsWith("Connecting")))) {
    await sql`update tracker.sessions set last = ${now} ${addr && label ? sql`, label = ${label}` : sql``} where id = ${prev.id}`;
    return prev.id;
  }
  return (await sql`insert into tracker.sessions (player_id, place, label, start, last) values (${playerId}, ${place}, ${label}, ${now}, ${now}) returning id`)[0].id;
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
function bmUrl(v: unknown) {
  const s = str(v, 200);
  if (!s) return "";
  const m = /^(?:https?:\/\/)?(?:www\.)?battlemetrics\.com\/(?:rcon\/)?players\/(\d+)/i.exec(s);
  if (!m) throw new Bad("Ссылка BattleMetrics должна вести на страницу игрока");
  return `https://www.battlemetrics.com/players/${m[1]}`;
}
const one = async (id: unknown) => {
  const [p] = await sql`select * from tracker.players where id = ${num(id)}`;
  if (!p) throw new Bad("Игрок не найден", 404);
  return p;
};

const actions: Record<string, (a: Args) => Promise<unknown>> = {
  async overview() {
    const [players, recent, nicks, servers, s] = await Promise.all([
      sql`select p.id, p.steam_id, p.nick, p.grp, p.avatar, p.is_public, p.state, p.presence, p.checked, p.session_id, (select max(last) from tracker.sessions where player_id = p.id) as last_rust from tracker.players p`,
      sql`select id, player_id, place, label, start, last from tracker.sessions where last > now() - interval '7 days' order by start`,
      sql`select player_id, nick from tracker.nicks`,
      sql`select id, name, host, port, ip, up, online, slots, checked from tracker.servers order by id`,
      sql`select k, v from tracker.settings where k in ('last_poll', 'problems', 'addr_stats', 'steam_key')`,
    ]);
    const o = Object.fromEntries(s.map((x) => [x.k, x.v]));
    const [seen, total] = (o.addr_stats ?? "0:0").split(":").map(Number);
    return { now: new Date(), lastPoll: o.last_poll ?? null, problems: JSON.parse(o.problems ?? "[]"), hasKey: !!o.steam_key, addrSeen: seen, addrTotal: total, players, recent, nicks, servers };
  },
  async player(a) {
    const p = await one(a.id);
    const [nicks, sessions] = await Promise.all([
      sql`select nick, first, last from tracker.nicks where player_id = ${p.id} order by last desc, first desc`,
      sql`select id, place, label, start, last from tracker.sessions where player_id = ${p.id} order by last desc, id desc limit 1000`,
    ]);
    return { now: new Date(), ...p, nicks, sessions };
  },
  async add(a) {
    const st = await resolveSteam(str(a.input, 200));
    const [had] = await sql`select id from tracker.players where steam_id = ${st.id}`;
    if (had) return { id: had.id, had: true };
    const [{ n }] = await sql`select count(*)::int as n from tracker.players`;
    if (n >= 200) throw new Bad("В трекере уже 200 игроков, это предел");
    const [p] = await sql`insert into tracker.players (steam_id, nick, avatar, is_public, grp) values (${st.id}, ${str(st.nick, 64) || st.id}, ${st.avatar}, ${st.isPublic}, ${str(a.grp, 40)}) returning id`;
    await sql`insert into tracker.nicks (player_id, nick) values (${p.id}, ${str(st.nick, 64) || st.id})`;
    await poll(true);
    return { id: p.id };
  },
  async save(a) {
    const p = await one(a.id);
    await sql`update tracker.players set grp = ${str(a.grp, 40)}, note = ${str(a.note, 2000)}, bm_url = ${bmUrl(a.bm_url)} where id = ${p.id}`;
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
    try { await load(`${STEAM_API}/ISteamUser/GetPlayerSummaries/v2/?key=${key}&steamids=76561197960435530`); }
    catch (e) { throw new Bad((e as Error).message.startsWith("Steam не принял") ? "Steam не принял этот ключ" : (e as Error).message); }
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
      await poll(false);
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
