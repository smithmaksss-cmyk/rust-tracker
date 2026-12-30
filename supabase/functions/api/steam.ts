// Всё, что трекер берёт у Steam.
import { Bad, str } from "./db.ts";

const STEAM_API = "https://api.steampowered.com";
const COMMUNITY = "https://steamcommunity.com";
export const RUST = "252490";

export type Steam = { id: string; nick: string; avatar: string; isPublic: boolean; online: boolean; game: string; addr: string };

export async function load(url: string) {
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
export async function each<T>(list: T[], workers: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(workers, list.length) }, async () => { while (i < list.length) await fn(list[i++]); }));
}
export async function steamInfo(ids: string[], key: string | undefined, problems: Set<string>) {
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
export async function presenceOf(id: string) {
  try { return str(JSON.parse(await load(`${COMMUNITY}/miniprofile/${BigInt(id) - 76561197960265728n}/json/`)).in_game?.rich_presence, 120); } catch { return ""; }
}
export async function serversAt(ip: string, key: string) {
  const r = JSON.parse(await load(`${STEAM_API}/IGameServersService/GetServerList/v1/?key=${key}&limit=50&filter=${encodeURIComponent(`\\appid\\${RUST}\\gameaddr\\${ip}`)}`));
  return (r.response?.servers ?? []) as { addr: string; gameport: number; name: string; players: number; max_players: number }[];
}
export const pick = (list: Awaited<ReturnType<typeof serversAt>>, port: number) => list.find((s) => s.gameport === port) ?? list.find((s) => s.addr.endsWith(`:${port}`));

export async function resolveSteam(input: string) {
  const id = /(?:^|\/profiles\/)(7656119\d{10})(?:\D|$)/.exec(input)?.[1];
  const name = id ? null : /steamcommunity\.com\/id\/([\w-]+)/i.exec(input)?.[1];
  if (!id && !name) throw new Bad("Нужна ссылка на профиль Steam или SteamID из 17 цифр");
  const p = fromXml(await load(id ? `${COMMUNITY}/profiles/${id}/?xml=1` : `${COMMUNITY}/id/${name}/?xml=1`));
  if (!p) throw new Bad("Steam не нашёл такой профиль");
  return p;
}
export async function checkKey(key: string) {
  try { await load(`${STEAM_API}/ISteamUser/GetPlayerSummaries/v2/?key=${key}&steamids=76561197960435530`); }
  catch (e) { throw new Bad((e as Error).message.startsWith("Steam не принял") ? "Steam не принял этот ключ" : (e as Error).message); }
}

// Поиск людей по нику, как на странице поиска Steam
export async function searchSteam(text: string) {
  const headers = { "accept-language": "en" };
  let html = "";
  try {
    const page = await fetch(`${COMMUNITY}/search/users/`, { headers, signal: AbortSignal.timeout(12_000) });
    await page.body?.cancel();
    const sid = page.headers.getSetCookie().map((c) => /^sessionid=([^;]+)/.exec(c)?.[1]).find(Boolean) ?? "";
    const r = await fetch(`${COMMUNITY}/search/SearchCommunityAjax?text=${encodeURIComponent(text)}&filter=users&sessionid=${sid}&steamid_user=false&page=1`,
      { headers: { ...headers, cookie: `sessionid=${sid}`, "x-requested-with": "XMLHttpRequest", referer: `${COMMUNITY}/search/users/` }, signal: AbortSignal.timeout(12_000) });
    if (r.status === 429) throw new Bad("Steam просит подождать: слишком много запросов", 502);
    html = String(JSON.parse(await r.text()).html ?? "");
  } catch (e) { if (e instanceof Bad) throw e; throw new Bad("Поиск Steam сейчас не отвечает. Попробуйте ещё раз или вставьте ссылку на профиль", 502); }
  return html.split('class="search_row"').slice(1).flatMap((row) => {
    const account = /data-miniprofile="(\d+)"/.exec(row)?.[1];
    if (!account) return [];
    const plain = (x?: string) => unxml((x ?? "").replace(/<[^>]*>/g, "")).trim();
    return [{ id: String(BigInt(account) + 76561197960265728n), nick: plain(/class="searchPersonaName"[^>]*>([\s\S]*?)<\/a>/.exec(row)?.[1]),
      avatar: picture(/<img src="([^"]+)"/.exec(row)?.[1]), aka: plain(/Also known as:([\s\S]*?)<\/div>/.exec(row)?.[1]).slice(0, 200) }];
  }).slice(0, 20);
}

// Прошлые ники, которые помнит сам Steam (до 10 штук)
function steamDate(s: string) {
  const m = /(\d+) (\w{3})(?:, (\d{4}))? @ (\d+):(\d+)(am|pm)/.exec(s);
  const month = m ? "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(m[2]) / 3 : -1;
  if (!m || month < 0) return null;
  const make = (y: number) => new Date(Date.UTC(y, month, Number(m[1]), Number(m[4]) % 12 + (m[6] === "pm" ? 12 : 0) + 8, Number(m[5]))); // Steam пишет тихоокеанское время
  if (m[3]) return make(Number(m[3]));
  const d = make(new Date().getUTCFullYear());
  return d.getTime() > Date.now() + 86_400_000 ? make(new Date().getUTCFullYear() - 1) : d;
}
async function aliases(id: string) {
  try {
    return (JSON.parse(await load(`${COMMUNITY}/profiles/${id}/ajaxaliases/`)) as { newname: string; timechanged: string }[])
      .map((a) => ({ nick: str(unxml(a.newname), 64), at: steamDate(a.timechanged) })).filter((a) => a.nick && a.at);
  } catch { return []; }
}
// Закрытые данные Steam отдаёт ошибкой: для профиля это просто «нет данных»
async function maybe(url: string) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(12_000) }); return r.ok ? JSON.parse(await r.text()) : (await r.body?.cancel(), null); } catch { return null; }
}

export async function fullProfile(id: string, key?: string) {
  const xml = await load(`${COMMUNITY}/profiles/${id}/?xml=1`);
  const st = fromXml(xml);
  if (!st) throw new Bad("Steam не нашёл такой профиль", 404);
  const [nicks, live, presence, games, bans, stats] = await Promise.all([
    aliases(id),
    key ? steamInfo([id], key, new Set()).then((m) => m.get(id), () => undefined) : undefined,
    st.game === RUST ? presenceOf(id) : "",
    key ? maybe(`${STEAM_API}/IPlayerService/GetOwnedGames/v1/?key=${key}&steamid=${id}&include_played_free_games=1&appids_filter[0]=${RUST}`) : null,
    key ? maybe(`${STEAM_API}/ISteamUser/GetPlayerBans/v1/?key=${key}&steamids=${id}`) : null,
    key ? maybe(`${STEAM_API}/ISteamUserStats/GetUserStatsForGame/v2/?key=${key}&appid=${RUST}&steamid=${id}`) : null,
  ]);
  const own = games?.response?.games?.find((g: { appid: number }) => String(g.appid) === RUST);
  const shown = xml.split("<mostPlayedGame>").slice(1).find((g) => g.includes(`/app/${RUST}`)) ?? "";
  const hours = (s: string) => (s ? Number(s.replace(/,/g, "")) : null);
  const ban = bans?.players?.[0];
  const all = Object.fromEntries((stats?.playerstats?.stats ?? []).map((s: { name: string; value: number }) => [s.name, s.value]));
  const want = ["kill_player", "deaths", "headshot", "bullet_hit_player", "bullet_fired", "harvested_wood", "harvested_stones"];
  const { id: steamId, nick, avatar, isPublic, online, game } = { ...st, ...(live ?? {}) };
  return {
    id: steamId, nick, avatar: picture(tag(xml, "avatarFull")) || avatar, isPublic, online, game, addr: live?.addr || st.addr, presence, nicks,
    since: tag(xml, "memberSince").slice(0, 40),
    hours: own ? own.playtime_forever / 60 : hours(tag(shown, "hoursOnRecord")),
    hours2w: own ? (own.playtime_2weeks ?? 0) / 60 : hours(tag(shown, "hoursPlayed")),
    vac: ban ? ban.NumberOfVACBans : Number(tag(xml, "vacBanned")) || 0, gameBans: ban ? ban.NumberOfGameBans : null, banDays: ban && (ban.NumberOfVACBans || ban.NumberOfGameBans) ? ban.DaysSinceLastBan : null,
    stats: Object.fromEntries(want.filter((k) => typeof all[k] === "number").map((k) => [k, all[k]])),
  };
}
