// Серверы Rust: список и страница сервера. Ничего не сохраняем, кроме названий: спрашиваем, когда страницу открыли.
// Полные сведения даёт источник истории. Если он недоступен, остаётся то, что знает Steam: онлайн, очередь, карта и вайп
import { type Args, Bad, setting, sql, str } from "./core.ts";
import { get, hasLive, isRust, type Json, saveVenues, venueOf } from "./live.ts";
import { each, pick, serverList, serversAt, type SteamServer } from "./steam.ts";
import { seenBy, type User } from "./people.ts";

const ADDR = /^\d{1,3}(\.\d{1,3}){3}:\d{1,5}$/;
const limit = (v: unknown) => (Number(v) > 0 && Number(v) < 50 ? Number(v) : null);
const later = (...d: unknown[]) => d.map((x) => Date.parse(String(x))).filter((t) => t > 0 && t < Date.now()).sort((a, b) => b - a)[0];
const iso = (t?: number) => (t ? new Date(t).toISOString() : null);
const tagged = (tags: string[], k: RegExp) => tags.map((t) => k.exec(t)?.[1]).find(Boolean);

function fromLive(s: Json) {
  const a = s.attributes, d = a.details ?? {}, o = d.rust_settings ?? {}, tags: string[] = d.tags ?? [];
  return {
    addr: `${a.ip}:${a.port}`, name: str(a.name, 200), status: str(a.status, 20), country: str(a.country, 2), players: a.players ?? 0, max: a.maxPlayers ?? 0, queue: d.rust_queued_players ?? 0, rank: a.rank || null,
    type: d.rust_type ?? "", group: limit(o.groupLimit) ?? limit(o.teamUILimit) ?? limit(tagged(tags, /^ts(\d+)$/)), rate: o.rates?.gather ?? null, pve: !!d.pve, premium: !!d.rust_premium,
    // «Последний вайп» у источника бывает старым, а дата создания мира верна всегда: берём более позднюю
    wipe: iso(later(d.rust_born, d.rust_last_wipe)), next: Date.parse(d.rust_next_wipe) > Date.now() ? d.rust_next_wipe : null, size: d.rust_world_size ?? null,
  };
}
function fromSteam(s: SteamServer) {
  const tags = (s.gametype ?? "").split(","), born = Number(tagged(tags, /^born(\d+)$/));
  return {
    addr: `${s.addr.split(":")[0]}:${s.gameport}`, name: str(s.name, 200), status: "online", country: "", players: s.players, max: s.max_players, queue: Number(tagged(tags, /^qp(\d+)$/) ?? 0), rank: null,
    type: tags.includes("modded") ? "modded" : "", group: limit(tagged(tags, /^ts(\d+)$/)), rate: null, pve: tags.includes("pve"), premium: tags.includes("premium"), wipe: born ? iso(born * 1000) : null, next: null, size: null,
  };
}
type Short = Omit<ReturnType<typeof fromLive>, "rate" | "rank" | "size" | "next"> & { rate: number | null; rank: number | null; size: number | null; next: string | null };
// Источник не отвечает или подписка кончилась: берём запасной путь
async function either<T>(live: () => Promise<T>, steam: (key: string) => Promise<Json>): Promise<T & { full: boolean }> {
  if (hasLive()) { try { return { ...await live(), full: true }; } catch (e) { if (e instanceof Bad) throw e; console.error("servers", (e as Error).message); } }
  const key = await setting("steam_key");
  if (!key) throw new Bad("Список серверов сейчас недоступен", 502);
  return { ...await steam(key), full: false };
}

// Ответы держим в памяти минуту: страницу могут открыть сразу несколько человек
const kept = new Map<string, { at: number; v: Promise<unknown> }>();
function keep<T>(k: string, fn: () => Promise<T>): Promise<T> {
  const had = kept.get(k);
  if (had && Date.now() - had.at < 60_000) return had.v as Promise<T>;
  if (kept.size > 200) kept.clear();
  const v = fn();
  kept.set(k, { at: Date.now(), v });
  v.catch(() => kept.delete(k));
  return v;
}

export async function listServers(a: Args, u: User) {
  const q = str(a.q, 100), country = /^[A-Z]{2}$/.test(String(a.country)) ? String(a.country) : "", now = new Date();
  if (!q && a.view !== "top") {
    // Серверы, на которых за месяц были люди из списков этого человека; сверху те, где провели больше времени
    const ours = await sql`select t.place, sum(extract(epoch from t.last - t.start))::int as sec from tracker.timeline t join tracker.players p on p.id = t.player_id and ${seenBy(u)}
      where t.last > now() - interval '30 days' and t.place like '%.%:%' group by 1 order by 2 desc limit 60`;
    const addrs = ours.map((x) => String(x.place)), order = new Map(addrs.map((x, i) => [x, i]));
    if (!addrs.length) return { now, full: hasLive(), list: [] };
    const r = await either(async () => {
      const ids = (await sql`select id from tracker.venues where addr = any(${addrs}::text[])`).map((x) => x.id);
      if (!ids.length) return { list: [] as Short[] };
      const got = await keep(`ids:${ids}`, () => get(`/servers?filter[game]=rust&filter[ids][whitelist]=${ids.join(",")}&page[size]=100`));
      return { list: got.data.filter(isRust).map(fromLive) as Short[] };
    }, async (key) => {
      const list: Short[] = [];
      await each([...new Set(addrs.map((x) => x.split(":")[0]))].slice(0, 30), 6, async (ip) => { for (const s of await serversAt(ip, key).catch(() => [])) { const x = fromSteam(s); if (order.has(x.addr)) list.push(x); } });
      return { list };
    });
    const once = new Map<string, Short>();
    for (const s of r.list) if (order.has(s.addr) && once.get(s.addr)?.status !== "online") once.set(s.addr, s);
    return { now, full: r.full, list: [...once.values()].sort((x, y) => Number(y.status === "online") - Number(x.status === "online") || order.get(x.addr)! - order.get(y.addr)!) };
  }
  const r = await either(async () => {
    const got = await keep(`q:${q}:${country}`, () => get(`/servers?filter[game]=rust&page[size]=100${q ? `&filter[search]=${encodeURIComponent(ADDR.test(q) ? `"${q}"` : q)}` : "&sort=-players"}${country ? `&filter[countries][]=${country}` : ""}`));
    return { list: got.data.filter(isRust).map(fromLive) as Short[] };
  }, async (key) => {
    const ip = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/.exec(q)?.[1];
    const got = await keep(`steam:${q}`, () => (ip ? serversAt(ip, key) : serverList(q ? `\\name_match\\*${q.replaceAll("\\", "")}*` : "\\empty\\1", q ? 200 : 5000, key)));
    return { list: got.map(fromSteam) as Short[] };
  });
  return { now, full: r.full, list: r.list.filter((s) => s.status === "online" || q).sort((x, y) => Number(y.status === "online") - Number(x.status === "online") || y.players - x.players).slice(0, 100) };
}

const span = (days: number, to = Date.now()) => `start=${new Date(to - days * 86_400_000).toISOString()}&stop=${new Date(to).toISOString()}`;
const points = (r: Json) => r.data.map((x: Json) => [Date.parse(x.attributes.timestamp), x.attributes.value, x.attributes.min ?? null, x.attributes.max ?? null]).sort((a: number[], b: number[]) => a[0] - b[0]);
const addrOf = (a: Args) => { const x = str(a.addr, 30); if (!ADDR.test(x)) throw new Bad("Сервер не найден", 404); return x; };
const none = (e: unknown) => { console.error("server", (e as Error).message); return null; };

export async function oneServer(a: Args, u: User) {
  const addr = addrOf(a);
  const r = await either(() => keep(`one:${addr}`, async () => {
    const id = await venueOf(addr);
    if (!id) throw new Error(`no such server ${addr}`);
    const [main, count, players, off, top] = await Promise.all([get(`/servers/${id}`), get(`/servers/${id}/player-count-history?${span(7)}&resolution=60`).catch(none), get(`/servers/${id}/unique-player-history?${span(8)}`).catch(none),
      get(`/servers/${id}/relationships/outages?page[size]=6`).catch(none), get(`/servers/${id}/relationships/leaderboards/time?page[size]=10&filter[period]=${new Date(Date.now() - 30 * 86_400_000).toISOString()}:${new Date().toISOString()}`).catch(none)]);
    await saveVenues([main.data]);
    const at = main.data.attributes, d = at.details ?? {}, o = d.rust_settings ?? {}, m = d.rust_maps ?? {}, tags: string[] = d.tags ?? [];
    return {
      server: fromLive(main.data) as Short, history: count ? points(count) : [], daily: players ? points(players).slice(0, -1) : [],
      outages: off ? { count: off.meta?.count ?? null, list: off.data.map((x: Json) => [x.attributes.start, x.attributes.stop ?? null]) } : null,
      top: (top?.data ?? []).map((x: Json) => ({ id: String(x.id), nick: str(x.attributes.name, 64), sec: x.attributes.value })),
      more: {
        host: str(at.address, 100), since: at.createdAt ?? null, query: at.portQuery ?? null, site: /^https?:\/\//.test(d.rust_url ?? "") ? str(d.rust_url, 300) : "", text: str(d.rust_description, 4000).replaceAll("\\n", "\n").replaceAll("\\t", "\t"),
        seed: d.rust_world_seed ?? null, map: str(d.map, 100), rustmaps: /^https:\/\/rustmaps\.com\//.test(m.url ?? "") ? m.url : "", thumb: /^https:\/\/content\.rustmaps\.com\//.test(m.thumbnailUrl ?? "") ? m.thumbnailUrl : "", monuments: m.monumentCounts ?? null,
        rates: o.rates ?? null, upkeep: o.upkeep ?? null, decay: o.decay ?? null, kits: o.kits ?? null, blueprints: o.blueprints ?? null, zone: str(o.timeZone, 60), schedule: o.wipes ?? [], wipes: (d.rust_wipes ?? []).slice(0, 5),
        fps: d.rust_fps ?? null, fpsAvg: d.rust_fps_avg ?? null, uptime: d.rust_uptime ?? null, entities: d.rust_ent_cnt_i ?? null, version: tagged(tags, /^v(\d+)$/) ?? "", mode: str(d.rust_gamemode, 30),
      },
    };
  }), async (key) => {
    const s = pick(await serversAt(addr.split(":")[0], key), Number(addr.split(":")[1]));
    if (!s) throw new Bad("Этот сервер сейчас не в сети", 404);
    return { server: fromSteam(s) as Short, history: [], daily: [], outages: null, top: [], more: null };
  });
  // Свои люди: кто был здесь за неделю и кто из них попал в список самых играющих
  const [ours, known] = await Promise.all([
    sql`select p.steam_id, p.nick, p.avatar, max(t.last) as last, sum(extract(epoch from least(t.last, now()) - greatest(t.start, now() - interval '7 days')))::int as sec from tracker.timeline t join tracker.players p on p.id = t.player_id and ${seenBy(u)}
      where t.place = ${addr} and t.last > now() - interval '7 days' group by 1, 2, 3 order by 5 desc limit 50`,
    r.top.length ? sql`select person, steam_id from tracker.players p where person = any(${r.top.map((x: { id: string }) => x.id)}::bigint[]) and ${seenBy(u)}` : [],
  ]);
  const steamOf = new Map(known.map((x) => [String(x.person), x.steam_id]));
  return { now: new Date(), ...r, ours, top: r.top.map((x: { id: string; nick: string; sec: number }) => ({ nick: x.nick, sec: x.sec, steam: steamOf.get(x.id) ?? null })) };
}
// Онлайн за другой срок: сутки и неделя по часам, месяц по дням
export async function serverOnline(a: Args) {
  const addr = addrOf(a), days = [1, 7, 30].includes(Number(a.days)) ? Number(a.days) : 7;
  if (!hasLive()) return { days, history: [] };
  return { days, history: await keep(`on:${addr}:${days}`, async () => { const id = await venueOf(addr); return id ? points(await get(`/servers/${id}/player-count-history?${span(days)}&resolution=${days === 30 ? 1440 : 60}`)) : []; }).catch(() => { throw new Bad("График сейчас недоступен", 502); }) };
}
// Кто сейчас на сервере: только показываем, в базу не пишем
export async function serverPeople(a: Args, u: User) {
  const addr = addrOf(a);
  if (!hasLive()) throw new Bad("Список игроков сейчас недоступен", 502);
  const list = await keep(`who:${addr}`, async () => {
    const id = await venueOf(addr), r = id ? await get(`/servers/${id}?include=session&fields[server]=name`) : { included: [] };
    return (r.included ?? []).filter((x: Json) => x.type === "session" && !x.attributes.stop).map((x: Json) => ({ id: String(x.relationships?.player?.data?.id ?? ""), nick: str(x.attributes.name, 64), start: x.attributes.start })).sort((x: { start: string }, y: { start: string }) => (x.start < y.start ? -1 : 1));
  }).catch(() => { throw new Bad("Список игроков сейчас недоступен", 502); });
  const mine = new Map((list.length ? await sql`select person, steam_id from tracker.players p where person = any(${list.map((x: { id: string }) => x.id).filter(Boolean)}::bigint[]) and ${seenBy(u)}` : []).map((x) => [String(x.person), x.steam_id]));
  return { list: list.map((x: { id: string; nick: string; start: string }) => ({ nick: x.nick, start: x.start, steam: mine.get(x.id) ?? null })) };
}
