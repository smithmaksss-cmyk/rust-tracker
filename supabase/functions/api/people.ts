// Люди трекера: вход аккаунтом SPQR, роли, списки игроков и уведомления в Telegram.
import { type Args, Bad, failed, guard, newToken, same, saveSetting, setting, sha, sql, str } from "./core.ts";
import type { Happened } from "./events.ts";

const BOT = "https://caevkajdjnblyrrhlvgp.supabase.co/functions/v1/telegram";
const PAGE = "https://smithmaksss-cmyk.github.io/rust-tracker/";
export const KINDS = ["join", "leave", "move", "nick", "ban"];
export type User = { id: string; tg_id: string | null; discord_id: string | null; name: string; owner: boolean; alerts: boolean; discord: boolean; kinds: string[] };

// ---------- Списки ----------
// Чей список: null — общий
export const listOf = (u: User, a: Args) => (a.scope === "all" ? null : u.id);
export const inList = (list: string | null) => sql`(select * from tracker.lists where user_id is not distinct from ${list}::bigint)`;
// Игрок виден человеку, если он в его списке или в общем
export const seenBy = (u: User) => sql`exists (select 1 from tracker.lists l where l.player_id = p.id and (l.user_id = ${u.id} or l.user_id is null))`;
export const limits = { all: 300, mine: 50 };

// После правки списков: лишние уведомления убираем, а игрока без списков больше не проверяем
export async function tidy() {
  await sql`delete from tracker.alerts a where not exists (select 1 from tracker.lists l where l.player_id = a.player_id and (l.user_id = a.user_id or l.user_id is null))`;
  await sql`update tracker.players p set idle_since = now(), state = 'new', session_id = null, told = null, mark = null where idle_since is null and not exists (select 1 from tracker.lists where player_id = p.id)`;
}

// ---------- Связь с ботом ----------
// Кого назвал SPQR: в ответе только граждане и выше
type Who = { discord: string; tg: string | null; nick: string; owner: boolean };
async function bot(body: Record<string, unknown>) {
  const r = await fetch(BOT, { method: "POST", headers: { "content-type": "application/json", "x-tracker": (await setting("bot_key")) ?? "" }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000) });
  if (!r.ok) { await r.body?.cancel(); throw new Error(`bot ${r.status}`); }
  return await r.json();
}
export async function fromBot(key: string) {
  const peer = await setting("bot_peer");
  return !!peer && same(await sha(key), peer);
}
const html = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

// Роли в клане меняются: раз в 10 минут спрашиваем бота, у кого доступ ещё есть
export async function checkRoles(now: Date) {
  if (now.getTime() - Date.parse((await setting("roles_at")) ?? "0") < 10 * 60_000) return;
  const ids = (await sql`select discord_id from tracker.users where discord_id is not null`).map((x) => String(x.discord_id));
  if (ids.length) {
    const r: { ok: Who[] } = await bot({ action: "access", ids });
    if (!Array.isArray(r?.ok)) throw new Error("bot answer");
    const fresh = sql`jsonb_to_recordset(${sql.json(r.ok)}) x(discord text, tg bigint, nick text)`;
    await sql`update tracker.users set off_since = coalesce(off_since, ${now}) where not owner and discord_id is not null and discord_id <> all(${r.ok.map((x) => x.discord)}::text[])`;
    // Telegram могли привязать заново: сначала снимаем старые, потом ставим новые
    await sql`update tracker.users u set tg_id = null from ${fresh} where u.discord_id = x.discord and u.tg_id is distinct from x.tg`;
    await sql`update tracker.users u set off_since = null, tg_id = x.tg, name = coalesce(nullif(x.nick, ''), u.name) from ${fresh} where u.discord_id = x.discord`;
    await sql`delete from tracker.users where off_since < now() - interval '30 days' and not owner`;
    await tidy();
  }
  await saveSetting("roles_at", now.toISOString());
}

const LINE: Record<Happened["kind"], (e: Happened) => string> = {
  join: (e) => (e.text ? `зашёл на сервер: ${html(e.text)}` : "зашёл в Rust, сервер скрыт"),
  leave: (e) => (e.text ? `вышел с сервера: ${html(e.text)}` : "вышел из Rust"),
  move: (e) => `сменил сервер: ${html(e.text)}`,
  nick: (e) => `сменил ник, теперь ${html(e.text)}`,
  ban: () => "получил бан",
};
const MARK = { join: "🟢", leave: "⚪️", move: "🔵", nick: "✏️", ban: "⛔️" };
const line = (e: Happened, steamId: string) => `${MARK[e.kind]} <a href="${PAGE}${steamId ? `#/p/${steamId}` : ""}">${html(e.nick)}</a> ${LINE[e.kind](e)}`;
// Каждому одно сообщение за проверку, даже если событий несколько
export async function notify(list: Happened[]) {
  if (!list.length) return;
  const who = await sql`select a.player_id, u.id, u.tg_id, u.discord_id, u.alerts, u.discord, u.kinds, p.steam_id from tracker.alerts a join tracker.users u on u.id = a.user_id join tracker.players p on p.id = a.player_id
    where a.player_id in ${sql([...new Set(list.map((e) => e.playerId))])} and (u.tg_id is not null and u.alerts or u.discord_id is not null and u.discord) and u.off_since is null
    and exists (select 1 from tracker.lists l where l.player_id = a.player_id and (l.user_id = a.user_id or l.user_id is null))`;
  const mail = new Map<string, { to: typeof who[number]; events: [Happened, string][] }>();
  for (const e of list) for (const w of who) {
    if (w.player_id !== e.playerId || !w.kinds.includes(e.kind)) continue;
    const box = mail.get(w.id) ?? { to: w, events: [] };
    box.events.push([e, w.steam_id]); mail.set(w.id, box);
  }
  const letters = [...mail.values()].flatMap(({ to, events }) => lettersFor(events.slice(0, 20), to.alerts ? to.tg_id : null, to.discord ? to.discord_id : null));
  if (letters.length) await deliver(letters);
}
type Letter = { to: string; text: string; via?: "discord" };
// Тот же текст для Telegram (HTML) и для Discord (разметка с ссылкой без картинки-превью)
const unhtml = (s: string) => s.replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const md = (s: string) => s.replace(/[\\*_~`|[\]()<>#@]/g, "\\$&");
const lineMd = (e: Happened, steamId: string) => `${MARK[e.kind]} [${md(e.nick)}](<${PAGE}${steamId ? `#/p/${steamId}` : ""}>) ${md(unhtml(LINE[e.kind](e)))}`;
function lettersFor(events: [Happened, string][], tg: string | null, discord: string | null): Letter[] {
  return [...(tg ? [{ to: String(tg), text: events.map(([e, id]) => line(e, id)).join("\n") }] : []), ...(discord ? [{ to: String(discord), via: "discord" as const, text: events.map(([e, id]) => lineMd(e, id)).join("\n") }] : [])];
}
type Sent = { closed?: string[]; failed?: string[]; dcClosed?: string[]; dcFailed?: string[] };
async function deliver(list: Letter[]) {
  const all: Required<Sent> = { closed: [], failed: [], dcClosed: [], dcFailed: [] };
  for (let i = 0; i < list.length; i += 50) {
    const r: Sent = await bot({ action: "send", list: list.slice(i, i + 50) });
    for (const k of Object.keys(all) as (keyof Sent)[]) all[k].push(...r[k] ?? []);
  }
  // Личка закрыта или бот заблокирован: больше не пишем, пока человек сам не включит
  if (all.closed.length) await sql`update tracker.users set alerts = false where tg_id = any(${all.closed}::bigint[])`;
  if (all.dcClosed.length) await sql`update tracker.users set discord = false where discord_id = any(${all.dcClosed}::text[])`;
  if (all.failed.length + all.dcFailed.length) console.error("bot: not sent", all.failed.length, all.dcFailed.length);
  return all;
}

// ---------- Вход ----------
export const botStop = (a: Args) => sql`update tracker.users set alerts = false where tg_id = ${str(a.tg_id, 16)}`;

// Один человек — один аккаунт. Владелец SPQR получает аккаунт владельца трекера
async function enter(who: Who) {
  const id = await sql.begin(async (t) => {
    await t`select pg_advisory_xact_lock(7304, 1)`;
    const rows = await t`select id from tracker.users where discord_id = ${who.discord} or tg_id = ${who.tg} or (owner and ${who.owner === true}) order by owner desc, id`;
    const nick = str(who.nick, 64);
    if (!rows.length) return (await t`insert into tracker.users (discord_id, tg_id, name) values (${who.discord}, ${who.tg}, ${nick}) returning id`)[0].id as string;
    const [me, ...rest] = rows;
    for (const old of rest) {
      for (const table of ["lists", "alerts"]) await t`update tracker.${t(table)} x set user_id = ${me.id} where user_id = ${old.id} and not exists (select 1 from tracker.${t(table)} y where y.user_id = ${me.id} and y.player_id = x.player_id)`;
      await t`update tracker.tokens set user_id = ${me.id} where user_id = ${old.id}`;
      await t`delete from tracker.users where id = ${old.id}`;
    }
    await t`update tracker.users set discord_id = ${who.discord}, tg_id = ${who.tg}, off_since = null, name = ${nick || "Без имени"} where id = ${me.id}`;
    return me.id as string;
  });
  return { token: await newToken(id) };
}
// В браузере уже открыт вход на сайт SPQR. Подлинность проверяет сам SPQR, здесь его пропуск не храним
export async function bySite(a: Args, ip: string) {
  await guard(ip);
  const jwt = str(a.jwt, 5000);
  let r: { signed: boolean; who: Who | null };
  try { r = jwt ? await bot({ action: "who", jwt }) : { signed: false, who: null }; } catch (e) { console.error((e as Error).message); throw new Bad("SPQR сейчас не отвечает. Попробуйте позже", 502); }
  if (!r.signed) { await failed(ip); throw new Bad("Войдите на сайте SPQR заново", 410); }
  if (!r.who) throw new Bad("Трекер открыт гражданам и сенаторам SPQR", 403);
  return await enter(r.who);
}

// ---------- Мои уведомления ----------
export async function setAlerts(u: User, a: Args) {
  const kinds = Array.isArray(a.kinds) ? KINDS.filter((k) => (a.kinds as unknown[]).includes(k)) : u.kinds;
  await sql`update tracker.users set alerts = ${a.on === true}, discord = ${a.discord === true}, kinds = ${kinds} where id = ${u.id}`;
  return {};
}
// Вкладка «Тест» у владельца: выдуманные события тем же текстом и тем же путём, что и настоящие, но только ему самому
export async function testEvents(u: User, list: { kind: Happened["kind"]; nick: string; text: string; steamId: string }[], tg: boolean, discord: boolean) {
  if (tg && !u.tg_id) throw new Bad("Сначала привяжите Telegram в профиле SPQR");
  const events = list.map((e): [Happened, string] => [{ ...e, playerId: "", was: "", at: new Date() }, e.steamId]), letters = lettersFor(events, tg ? u.tg_id : null, discord ? u.discord_id : null);
  if (!letters.length) throw new Bad("Выберите, куда отправить");
  let r;
  try { r = await deliver(letters); } catch (e) { console.error((e as Error).message); throw new Bad("Бот сейчас не отвечает. Попробуйте позже", 502); }
  const bad = [r.closed.length && "Telegram: бот не может вам написать. Откройте его и нажмите «Старт»", r.failed.length && "Telegram не принял сообщение", r.dcClosed.length && "Discord: личка закрыта. Разрешите личные сообщения от участников сервера SPQR", r.dcFailed.length && "Discord не принял сообщение"].filter(Boolean);
  return { text: unhtml(events.map(([e, id]) => line(e, id)).join("\n")), bad: bad.join(". ") };
}
