// Уведомления в личку Telegram и Discord: кому, о чём и каким текстом. Команды: счёт, сколько людей на сервере.
import { type Args, Bad, sql, str } from "./core.ts";
import { type Happened, html, KINDS, LINE, MARK } from "./events.ts";
import { bot, listOf, type User } from "./people.ts";

const PAGE = "https://smithmaksss-cmyk.github.io/rust-tracker/";
// Сообщение состоит из событий и счёта команд. Храним части, а не текст: потом из сообщения можно убрать одного игрока
type Event = { p: string; s: string; n: string; k: Happened["kind"]; t: string };
export type Team = { g: string; on: number; of: number; names: string; ids: string[] };
type Parts = { events: Event[]; teams: Team[] };
const of = (e: Happened, steamId: string): Event => ({ p: String(e.playerId), s: steamId, n: e.nick, k: e.kind, t: e.text });

// Один и тот же текст для Telegram (HTML) и для Discord (разметка, ссылка без картинки-превью)
const unhtml = (s: string) => s.replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const md = (s: string) => s.replace(/[\\*_~`|[\]()<>#@]/g, "\\$&");
const link = (e: Event) => `${PAGE}${e.s ? `#/p/${e.s}` : ""}`;
const score = (t: Team, safe: (s: string) => string) => `на сервере ${t.on} из ${t.of}${t.names ? ` (${safe(t.names.length > 200 ? `${t.names.slice(0, 200)}…` : t.names)})` : ""}`;
const asHtml = (m: Parts) => [...m.events.map((e) => `${MARK[e.k]} <a href="${link(e)}">${html(e.n)}</a> ${LINE[e.k](e.t)}`), ...m.teams.map((t) => `👥 <b>${html(t.g)}</b>: ${score(t, html)}`)].join("\n");
const asMd = (m: Parts) => [...m.events.map((e) => `${MARK[e.k]} [${md(e.n)}](<${link(e)}>) ${md(unhtml(LINE[e.k](e.t)))}`), ...m.teams.map((t) => `👥 **${md(t.g)}**: ${score(t, md)}`)].join("\n");
const render = (via: string, m: Parts) => (via === "discord" ? asMd(m) : asHtml(m));

const inTeam = sql`l.grp = w.grp and l.user_id is not distinct from case when w.common then null else w.user_id end`;
// Кто о ком получает сообщения: отмеченные игроки и все из команд, за которыми человек следит. О людях клана гражданам не пишем
const subs = sql`(select q.* from (select a.user_id, a.player_id from tracker.alerts a where exists (select 1 from tracker.lists l where l.player_id = a.player_id and (l.user_id = a.user_id or l.user_id is null))
      union select w.user_id, l.player_id from tracker.team_watch w join tracker.lists l on ${inTeam}) q join tracker.players k on k.id = q.player_id where tracker.may(q.user_id, k.steam_id))`;
// Каждому одно сообщение за проверку, даже если событий несколько
export async function notify(list: Happened[]) {
  if (!list.length) return;
  const who = await sql`select s.player_id, u.id, u.tg_id, u.discord_id, u.alerts, u.discord, u.kinds, p.steam_id from ${subs} s
    join tracker.users u on u.id = s.user_id join tracker.players p on p.id = s.player_id
    where s.player_id in ${sql([...new Set(list.map((e) => e.playerId))])} and (u.tg_id is not null and u.alerts or u.discord_id is not null and u.discord) and u.off_since is null`;
  if (!who.length) return;
  const mail = new Map<string, { to: typeof who[number]; events: Event[] }>();
  for (const e of list) for (const w of who) {
    if (w.player_id !== e.playerId || !w.kinds.includes(e.kind)) continue;
    const box = mail.get(w.id) ?? { to: w, events: [] };
    box.events.push(of(e, w.steam_id)); mail.set(w.id, box);
  }
  if (!mail.size) return;
  // Кто-то из команды зашёл или вышел: пишем счёт
  const teams = await sql`select w.user_id, w.grp, count(*)::int as total, count(*) filter (where p.mark->>'place' <> '')::int as up, string_agg(p.nick, ', ' order by p.nick) filter (where p.mark->>'place' <> '') as names,
      array_agg(p.id::text) filter (where p.mark->>'place' <> '') as up_ids, array_agg(p.id::text) as ids
    from tracker.team_watch w join tracker.lists l on ${inTeam} join tracker.players p on p.id = l.player_id where w.user_id in ${sql([...mail.keys()])} and tracker.may(w.user_id, p.steam_id) group by w.user_id, w.common, w.grp order by w.grp`;
  await deliver([...mail.values()].flatMap(({ to, events }) => {
    const moved = events.filter((e) => e.k === "join" || e.k === "leave").map((e) => e.p);
    return lettersFor(to.id, { events: events.slice(0, 20), teams: teams.filter((t) => t.user_id === to.id && t.ids.some((x: string) => moved.includes(x))).slice(0, 5).map((t) => ({ g: t.grp, on: t.up, of: t.total, names: t.names ?? "", ids: t.up_ids ?? [] })) },
      to.alerts ? to.tg_id : null, to.discord ? to.discord_id : null);
  }));
}
type Letter = { user: string; to: string; via: "telegram" | "discord"; parts: Parts };
const lettersFor = (user: string, parts: Parts, tg: string | null, discord: string | null): Letter[] => [...(tg ? [{ user, to: String(tg), via: "telegram" as const, parts }] : []), ...(discord ? [{ user, to: String(discord), via: "discord" as const, parts }] : [])];
type Sent = { closed?: string[]; failed?: string[]; dcClosed?: string[]; dcFailed?: string[] };
async function deliver(list: Letter[]) {
  const all: Required<Sent> = { closed: [], failed: [], dcClosed: [], dcFailed: [] };
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50), r: Sent & { ids?: (string | null)[] } = await bot({ action: "send", list: part.map((x) => ({ to: x.to, via: x.via, text: render(x.via, x.parts) })) });
    for (const k of Object.keys(all) as (keyof Sent)[]) all[k].push(...r[k] ?? []);
    for (const [n, x] of part.entries()) if (r.ids?.[n]) {
      const players = [...new Set([...x.parts.events.map((e) => e.p), ...x.parts.teams.flatMap((t) => t.ids)])].filter(Boolean);
      await sql`insert into tracker.sent (user_id, via, chat, msg, parts, players) values (${x.user}, ${x.via}, ${x.to}, ${r.ids[n]}, ${sql.json(x.parts)}, ${players}::bigint[])`;
    }
  }
  // Личка закрыта или бот заблокирован: больше не пишем, пока человек сам не включит
  if (all.closed.length) await sql`update tracker.users set alerts = false where tg_id = any(${all.closed}::bigint[])`;
  if (all.dcClosed.length) await sql`update tracker.users set discord = false where discord_id = any(${all.dcClosed}::text[])`;
  if (all.failed.length + all.dcFailed.length) console.error("bot: not sent", all.failed.length, all.dcFailed.length);
  return all;
}

// ---------- Убрать сообщения об игроке ----------
// Игрока убрали из трекера: у всех, кому он не виден, сообщения о нём удаляем, из общих вырезаем
export async function eraseAbout(playerId: string) {
  const rows = await sql`select s.id, s.parts from tracker.sent s where s.players @> ${[playerId]}::bigint[]
    and not exists (select 1 from tracker.lists l where l.player_id = ${playerId} and (l.user_id = s.user_id or l.user_id is null))`;
  await cutOut(rows, playerId);
  if (rows.length) await sweep().catch((e) => console.error("sweep", (e as Error).message));
}
// Уведомления отключили: сразу убираем сообщения об игроке. Ещё минуту следим, не ушло ли сообщение в последний момент
export async function quiet() {
  await sql`insert into tracker.heard (user_id, player_id) select user_id, player_id from ${subs} s on conflict (user_id, player_id) do update set off_at = null where heard.off_at is not null`;
  await sql`update tracker.heard h set off_at = now() where off_at is null and not exists (select 1 from ${subs} s where s.user_id = h.user_id and s.player_id = h.player_id)`;
  for (const h of await sql`select user_id, player_id from tracker.heard where off_at is not null limit 100`) {
    await cutOut(await sql`select id, parts from tracker.sent where user_id = ${h.user_id} and players @> ${[h.player_id]}::bigint[]`, h.player_id);
    await sql`delete from tracker.heard where user_id = ${h.user_id} and player_id = ${h.player_id} and off_at < now() - interval '1 minute'`;
  }
  await sweep(true);
}
// Ответ сайту и боту этого не ждёт
// deno-lint-ignore no-explicit-any
export const hush = () => (globalThis as any).EdgeRuntime?.waitUntil(quiet().catch((e) => console.error("quiet", e.message)));
async function cutOut(rows: Iterable<unknown>, playerId: string) {
  for (const { id, parts: m } of rows as Iterable<{ id: string; parts: Parts }>) {
    const events = m.events.filter((e) => e.p !== String(playerId));
    const teams = m.teams.map((t) => (t.ids.includes(String(playerId)) ? { ...t, names: "", ids: [] } : t));
    const players = [...new Set([...events.map((e) => e.p), ...teams.flatMap((t) => t.ids)])].filter(Boolean);
    await sql`update tracker.sent set parts = ${sql.json({ events, teams })}, players = ${players}::bigint[], todo = case when ${events.length} > 0 and todo is distinct from 'delete' then 'edit' else 'delete' end, tries = 0 where id = ${id}`;
  }
}
// Telegram не даёт удалять сообщения старше 48 часов, поэтому через 46 удаляем любое.
// Новое удаляем сразу (fresh), а что не вышло — повторяем раз в 2 минуты
export async function sweep(fresh = false) {
  await sql`update tracker.sent set todo = 'delete', tries = 0 where via = 'telegram' and at < now() - interval '46 hours' and todo is distinct from 'delete'`;
  const rows = await sql`update tracker.sent set tries = tries + 1 where id in (select id from tracker.sent where todo is not null and ${fresh ? sql`tries = 0` : sql`(tries < 30 or via = 'telegram' and at between now() - interval '48 hours' and now() - interval '46 hours')`} order by tries, id limit 60) returning id, via, chat, msg, at, todo, parts`;
  if (!rows.length) return;
  const r: { done?: boolean[] } = await bot({ action: "erase", list: rows.map((x) => ({ via: x.via, to: x.chat, id: x.msg, ...(x.todo === "edit" ? { text: render(x.via, x.parts) } : {}) })) });
  const ok = (todo: string) => rows.filter((x, i) => r.done?.[i] && x.todo === todo).map((x) => x.id);
  await sql`delete from tracker.sent where id = any(${ok("delete")}::bigint[])`;
  await sql`update tracker.sent set todo = null where id = any(${ok("edit")}::bigint[]) and todo = 'edit'`;
}

// ---------- Мои уведомления ----------
export async function setAlerts(u: User, a: Args) {
  const kinds = Array.isArray(a.kinds) ? KINDS.filter((k) => (a.kinds as unknown[]).includes(k)) : u.kinds;
  await sql`update tracker.users set alerts = ${a.on === true}, discord = ${a.discord === true}, kinds = ${kinds} where id = ${u.id}`;
  return {};
}
// Вкладка «Тест» у владельца: выдуманные события тем же текстом и тем же путём, что и настоящие, но только ему самому
export async function testEvents(u: User, list: Happened[], steamId: string, tg: boolean, discord: boolean, team: Team | null) {
  if (tg && !u.tg_id) throw new Bad("Сначала привяжите Telegram в профиле SPQR");
  const parts = { events: list.map((e) => of(e, steamId)), teams: team ? [team] : [] }, letters = lettersFor(u.id, parts, tg ? u.tg_id : null, discord ? u.discord_id : null);
  if (!letters.length) throw new Bad("Выберите, куда отправить");
  let r;
  try { r = await deliver(letters); } catch (e) { console.error((e as Error).message); throw new Bad("Бот сейчас не отвечает. Попробуйте позже", 502); }
  const bad = [r.closed.length && "Telegram: бот не может вам написать. Откройте его и нажмите «Старт»", r.failed.length && "Telegram не принял сообщение", r.dcClosed.length && "Discord: личка закрыта. Разрешите личные сообщения от участников сервера SPQR", r.dcFailed.length && "Discord не принял сообщение"].filter(Boolean);
  return { text: unhtml(asHtml(parts)), bad: bad.join(". ") };
}

// ---------- Команды ----------
export async function watchTeam(u: User, a: Args) {
  const grp = str(a.name, 40), common = !listOf(u, a);
  if (a.on === true) await sql`insert into tracker.team_watch select ${u.id}, ${common}, ${grp} where exists (select 1 from tracker.lists where grp = ${grp} and user_id is not distinct from ${listOf(u, a)}::bigint) on conflict do nothing`;
  else await sql`delete from tracker.team_watch where user_id = ${u.id} and common = ${common} and grp = ${grp}`;
  return {};
}
// Новое имя пустое: команду распускаем, игроки остаются в списке
export async function renameTeam(u: User, a: Args) {
  const from = str(a.name, 40), to = str(a.to, 40), list = listOf(u, a);
  if (!from || from === to) return {};
  await sql`update tracker.lists set grp = ${to} where grp = ${from} and user_id is not distinct from ${list}::bigint`;
  const mine = list ? sql`user_id = ${u.id} and not common` : sql`common`;
  if (to) await sql`insert into tracker.team_watch select user_id, common, ${to} from tracker.team_watch where grp = ${from} and ${mine} on conflict do nothing`;
  await sql`delete from tracker.team_watch where grp = ${from} and ${mine}`;
  return {};
}
export const watched = async (u: User, a: Args) => (await sql`select grp from tracker.team_watch where user_id = ${u.id} and common = ${!listOf(u, a)}`).map((x) => String(x.grp));
