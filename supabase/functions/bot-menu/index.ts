// Меню бота SPQR: галочки «о ком сообщать» прямо из Telegram и Discord. Меняет те же галочки, что и сайт.
// Зовёт только бот: узнаём его по отпечатку ключа. Кто нажал кнопку, боту подтверждают сами Telegram и Discord.
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, idle_timeout: 20 });
const send = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const PAGE = 8;

async function fromBot(key: string) {
  const mark = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const peer = String((await sql`select v from tracker.settings where k = 'bot_peer'`)[0]?.v ?? "");
  let d = mark.length ^ peer.length;
  for (let i = 0; i < mark.length; i++) d |= mark.charCodeAt(i) ^ peer.charCodeAt(i % (peer.length || 1));
  return d === 0;
}

// Отключили: пусть трекер сразу уберёт сообщения о них. Не ответил, уберёт сам при ближайшей проверке
const hush = (key: string) => {
  const p = fetch("https://rlhlyzhqyvzfaqqrbokh.supabase.co/functions/v1/api", { method: "POST", headers: { "Content-Type": "application/json", "x-bot": key }, body: '{"action":"quiet"}', signal: AbortSignal.timeout(20_000) }).then((r) => r.body?.cancel()).catch(() => {});
  // deno-lint-ignore no-explicit-any
  (globalThis as any).EdgeRuntime?.waitUntil(p);
};

type Item = { k: string; name: string; on: boolean };
// Ключ команды короткий: в кнопку Telegram помещается 64 байта, а название бывает длиннее
const teamKey = sql`'t' || left(md5(w.common::text || w.grp), 16)`;
const teams = (id: string) => sql`(select distinct l.user_id is null as common, l.grp from tracker.lists l join tracker.players k on k.id = l.player_id where l.grp <> '' and (l.user_id = ${id} or l.user_id is null) and tracker.may(${id}, k.steam_id))`;
const mates = sql`l.grp = w.grp and l.user_id is not distinct from case when w.common then null else w.user_id end`;

// Все, о ком человек может получать сообщения (людей клана видят только сенаторы): сначала команды, потом игроки. Игрок включён и тогда, когда следят за его командой
async function items(id: string): Promise<Item[]> {
  const t = await sql<Item[]>`select ${teamKey} as k, w.grp as name, exists (select 1 from tracker.team_watch x where x.user_id = ${id} and x.common = w.common and x.grp = w.grp) as on from ${teams(id)} w`;
  const p = await sql<Item[]>`select 'p' || p.id as k, p.nick as name, exists (select 1 from tracker.alerts a where a.user_id = ${id} and a.player_id = p.id)
      or exists (select 1 from tracker.team_watch w join tracker.lists l on ${mates} where w.user_id = ${id} and l.player_id = p.id) as on
    from tracker.players p where exists (select 1 from tracker.lists l where l.player_id = p.id and (l.user_id = ${id} or l.user_id is null)) and tracker.may(${id}, p.steam_id)`;
  const order = (a: Item, b: Item) => a.name.localeCompare(b.name, "ru") || (a.k < b.k ? -1 : 1);
  return [...[...t].sort(order), ...[...p].sort(order)];
}

// Возвращает пояснение, если вместе с игроком изменилось что-то ещё
async function turn(id: string, k: string, on: boolean): Promise<string> {
  if (k[0] === "t") {
    const [w] = await sql`select w.common, w.grp from ${teams(id)} w where ${teamKey} = ${k}`;
    if (!w) return "";
    if (on) await sql`insert into tracker.team_watch (user_id, common, grp) values (${id}, ${w.common}, ${w.grp}) on conflict do nothing`;
    else await sql`delete from tracker.team_watch where user_id = ${id} and common = ${w.common} and grp = ${w.grp}`;
    return "";
  }
  const player = k.slice(1);
  if (on) {
    await sql`insert into tracker.alerts (user_id, player_id) select ${id}, ${player}::bigint where exists (select 1 from tracker.lists where player_id = ${player}::bigint and (user_id = ${id} or user_id is null)) and tracker.may(${id}, (select steam_id from tracker.players where id = ${player}::bigint)) on conflict do nothing`;
    return "";
  }
  // За игроком следят вместе с командой: команду снимаем, остальных из неё отмечаем по одному
  return await sql.begin(async (q) => {
    const cut = await q`delete from tracker.team_watch w where w.user_id = ${id} and exists (select 1 from tracker.lists l where l.player_id = ${player}::bigint and ${mates}) returning w.common, w.grp`;
    for (const w of cut) await q`insert into tracker.alerts (user_id, player_id) select ${id}, l.player_id from tracker.lists l where l.grp = ${w.grp} and l.user_id is not distinct from ${w.common ? null : id}::bigint on conflict do nothing`;
    await q`delete from tracker.alerts where user_id = ${id} and player_id = ${player}::bigint`;
    return cut.length ? `За остальными из «${cut.map((w) => w.grp).join("», «")}» слежу по одному` : "";
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return send({ error: "Нужен POST" }, 405);
  try {
    if (!await fromBot(req.headers.get("x-bot") ?? "")) return send({ error: "Нет доступа" }, 401);
    const raw = await req.text(), a = raw.length < 4000 ? JSON.parse(raw) : null, key = /^(p\d{1,18}|t[0-9a-f]{16})$/;
    const via = a?.via === "discord" ? "discord" : a?.via === "telegram" ? "telegram" : null, who = String(a?.who ?? "");
    if (!via || !/^\d{1,25}$/.test(who)) return send({ error: "Неверный запрос" }, 400);
    const [me] = via === "discord" ? await sql`select id, discord as live from tracker.users where discord_id = ${who} and off_since is null` : await sql`select id, alerts as live from tracker.users where tg_id = ${who}::bigint and off_since is null`;
    const empty = { items: [], prev: false, next: false, live: true, note: "" };
    if (!me) return send(empty);
    // Остановили бота целиком
    if (a.act === "stop") { await (via === "discord" ? sql`update tracker.users set discord = false where id = ${me.id}` : sql`update tracker.users set alerts = false where id = ${me.id}`); return send({ ...empty, live: false }); }
    if (a.act === "none") { await sql.begin(async (q) => { await q`delete from tracker.alerts where user_id = ${me.id}`; await q`delete from tracker.team_watch where user_id = ${me.id}`; }); hush(req.headers.get("x-bot")!); return send({ ...empty, live: me.live }); }
    const item = key.test(String(a.item)) ? String(a.item) : "";
    const note = item && (a.act === "on" || a.act === "off") ? await turn(me.id, item, a.act === "on") : "";
    if (item && a.act === "off") hush(req.headers.get("x-bot")!);
    const all = await items(me.id), at = all.findIndex((x) => x.k === item), on = (x: Item) => x.on;
    let page: Item[];
    // Нажали на игрока: список остаётся тем же, чтобы можно было сразу включить обратно
    if (Array.isArray(a.keep) && a.keep.length) page = all.filter((x) => a.keep.includes(x.k)).slice(0, PAGE);
    else if (a.act === "next" && at >= 0) page = all.slice(at + 1).filter(on).slice(0, PAGE);
    else if (a.act === "prev" && at >= 0) page = all.slice(0, at).filter(on).slice(-PAGE);
    else page = all.filter(on).slice(0, PAGE);
    if (!page.length) page = all.filter(on).slice(0, PAGE);
    const first = page.length ? all.indexOf(page[0]) : 0, last = page.length ? all.indexOf(page.at(-1)!) : all.length;
    return send({ items: page, prev: all.slice(0, first).some(on), next: all.slice(last + 1).some(on), live: me.live, note, name: all[at]?.name ?? "" });
  } catch (e) {
    console.error((e as Error)?.message ?? "error");
    return send({ error: "Не получилось" }, 500);
  }
});
