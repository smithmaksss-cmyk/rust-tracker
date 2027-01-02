// Люди трекера: вход аккаунтом SPQR, роли и списки игроков.
import { type Args, Bad, failed, guard, newToken, same, saveSetting, setting, sha, sql, str } from "./core.ts";

const BOT = "https://caevkajdjnblyrrhlvgp.supabase.co/functions/v1/telegram";
export type User = { id: string; tg_id: string | null; discord_id: string | null; name: string; owner: boolean; senior: boolean; alerts: boolean; discord: boolean; kinds: string[] };

// ---------- Списки ----------
// Чей список: null — общий
export const listOf = (u: User, a: Args) => (a.scope === "all" ? null : u.id);
// Своих из клана видят только сенаторы и выше (tracker.may)
export const inList = (list: string | null, u: User) => sql`(select l.* from tracker.lists l join tracker.players k on k.id = l.player_id where l.user_id is not distinct from ${list}::bigint and tracker.may(${u.id}, k.steam_id))`;
export const noClan = (u: User | null) => sql`(${!u || u.owner || u.senior}::boolean or not exists (select 1 from tracker.clan_members c where c.steam_id = x.steam_id))`;
export async function notOurs(u: User, steamId: string) {
  if (!(await sql`select tracker.may(${u.id}, ${steamId}) as ok`)[0].ok) throw new Bad("Это человек из клана SPQR. За своими следят только сенаторы", 403);
}
// Игрок виден человеку, если он в его списке или в общем
export const seenBy = (u: User) => sql`exists (select 1 from tracker.lists l where l.player_id = p.id and (l.user_id = ${u.id} or l.user_id is null)) and tracker.may(${u.id}, p.steam_id)`;
export const limits = { all: 300, mine: 50 };

// После правки списков: лишние уведомления убираем, а игрока без списков больше не проверяем
export async function tidy() {
  await sql`delete from tracker.alerts a where not exists (select 1 from tracker.lists l where l.player_id = a.player_id and (l.user_id = a.user_id or l.user_id is null))`;
  await sql`delete from tracker.team_watch w where not exists (select 1 from tracker.lists l where l.grp = w.grp and l.user_id is not distinct from case when w.common then null else w.user_id end)`;
  await sql`update tracker.players p set idle_since = now(), state = 'new', session_id = null, told = null, mark = null where idle_since is null and not exists (select 1 from tracker.lists where player_id = p.id)`;
}

// ---------- Связь с ботом ----------
// Кого назвал SPQR: в ответе только граждане и выше
type Who = { discord: string; tg: string | null; nick: string; owner: boolean; senior: boolean };
export async function bot(body: Record<string, unknown>) {
  const r = await fetch(BOT, { method: "POST", headers: { "content-type": "application/json", "x-tracker": (await setting("bot_key")) ?? "" }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000) });
  if (!r.ok) { await r.body?.cancel(); throw new Error(`bot ${r.status}`); }
  return await r.json();
}
export async function fromBot(key: string) {
  const peer = await setting("bot_peer");
  return !!peer && same(await sha(key), peer);
}

// Роли в клане меняются: раз в 10 минут спрашиваем бота, у кого доступ ещё есть
export async function checkRoles(now: Date) {
  if (now.getTime() - Date.parse((await setting("roles_at")) ?? "0") < 10 * 60_000) return;
  const ids = (await sql`select discord_id from tracker.users where discord_id is not null`).map((x) => String(x.discord_id));
  if (ids.length) {
    const r: { ok: Who[]; clan?: string[] } = await bot({ action: "access", ids });
    if (!Array.isArray(r?.ok)) throw new Error("bot answer");
    const fresh = sql`jsonb_to_recordset(${sql.json(r.ok)}) x(discord text, tg bigint, nick text, senior boolean)`;
    await sql`update tracker.users set off_since = coalesce(off_since, ${now}) where not owner and discord_id is not null and discord_id <> all(${r.ok.map((x) => x.discord)}::text[])`;
    // Telegram могли привязать заново: сначала снимаем старые, потом ставим новые
    await sql`update tracker.users u set tg_id = null from ${fresh} where u.discord_id = x.discord and u.tg_id is distinct from x.tg`;
    await sql`update tracker.users u set off_since = null, tg_id = x.tg, senior = coalesce(x.senior, false), name = coalesce(nullif(x.nick, ''), u.name) from ${fresh} where u.discord_id = x.discord`;
    await sql`delete from tracker.users where off_since < now() - interval '30 days' and not owner`;
    // Пустой список значит сбой: прежний не трогаем
    if (r.clan?.length) {
      await sql`insert into tracker.clan_members select unnest(${r.clan}::text[]) on conflict do nothing`;
      await sql`delete from tracker.clan_members where steam_id <> all(${r.clan}::text[])`;
    }
    await tidy();
  }
  await saveSetting("roles_at", now.toISOString());
}

// ---------- Вход ----------
export const botStop = (a: Args) => sql`update tracker.users set alerts = false where tg_id = ${str(a.tg_id, 16)}`;

// Один человек — один аккаунт. Владелец SPQR получает аккаунт владельца трекера
async function enter(who: Who) {
  const id = await sql.begin(async (t) => {
    await t`select pg_advisory_xact_lock(7304, 1)`;
    const rows = await t`select id from tracker.users where discord_id = ${who.discord} or tg_id = ${who.tg} or (owner and ${who.owner === true}) order by owner desc, id`;
    const nick = str(who.nick, 64);
    if (!rows.length) return (await t`insert into tracker.users (discord_id, tg_id, name, senior) values (${who.discord}, ${who.tg}, ${nick}, ${who.senior === true}) returning id`)[0].id as string;
    const [me, ...rest] = rows;
    for (const old of rest) {
      for (const table of ["lists", "alerts"]) await t`update tracker.${t(table)} x set user_id = ${me.id} where user_id = ${old.id} and not exists (select 1 from tracker.${t(table)} y where y.user_id = ${me.id} and y.player_id = x.player_id)`;
      for (const table of ["tokens", "sent"]) await t`update tracker.${t(table)} set user_id = ${me.id} where user_id = ${old.id}`;
      await t`delete from tracker.users where id = ${old.id}`;
    }
    await t`update tracker.users set discord_id = ${who.discord}, tg_id = ${who.tg}, off_since = null, senior = ${who.senior === true}, name = ${nick || "Без имени"} where id = ${me.id}`;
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
