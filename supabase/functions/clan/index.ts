// Где сейчас играют люди клана SPQR. Спрашивает сайт SPQR раз в минуту и присылает только тех, кто дал ему согласие.
// Steam молчит о невидимках, а трекер видит их на серверах. Список клана держим у служебного человека: в списках трекера его никто не видит.
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2, idle_timeout: 20 });
const send = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
async function fromBot(key: string) {
  const mark = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const peer = String((await sql`select v from tracker.settings where k = 'bot_peer'`)[0]?.v ?? "");
  let d = mark.length ^ peer.length;
  for (let i = 0; i < mark.length; i++) d |= mark.charCodeAt(i) ^ peer.charCodeAt(i % (peer.length || 1));
  return d === 0;
}

// Прошлые ники с датами: по ним трекер находит историю человека на серверах
const MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";
export function steamDate(s: string): Date | null {
  const m = /(\d+) (\w{3})(?:, (\d{4}))? @ (\d+):(\d+)(am|pm)/.exec(s), month = m ? MONTHS.indexOf(m[2]) / 3 : -1;
  if (!m || month < 0) return null;
  const make = (y: number) => new Date(Date.UTC(y, month, Number(m[1]), Number(m[4]) % 12 + (m[6] === "pm" ? 12 : 0) + 8, Number(m[5]))); // Steam пишет тихоокеанское время
  const year = new Date().getUTCFullYear(), d = make(m[3] ? Number(m[3]) : year);
  return !m[3] && d.getTime() > Date.now() + 86_400_000 ? make(year - 1) : d;
}
const unxml = (s: string) => s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
async function aliases(id: string): Promise<{ nick: string; at: Date }[]> {
  try {
    const r = await fetch(`https://steamcommunity.com/profiles/${id}/ajaxaliases/`, { headers: { "accept-language": "en" }, signal: AbortSignal.timeout(8_000) });
    if (!r.ok) { await r.body?.cancel(); return []; }
    return (await r.json() as { newname: string; timechanged: string }[]).flatMap((a) => { const nick = unxml(String(a.newname)).replaceAll("\u0000", "").trim().slice(0, 64), at = steamDate(a.timechanged); return nick && at ? [{ nick, at }] : []; });
  } catch { return []; }
}

type One = { s: string; n: string; b: string | null };
async function keep(clan: string, list: One[]) {
  const ids = list.map((x) => x.s), have = new Set((await sql`select p.steam_id from tracker.lists l join tracker.players p on p.id = l.player_id where l.user_id = ${clan}`).map((x) => String(x.steam_id)));
  // Новых берём по трое за раз: у каждого спрашиваем у Steam прошлые ники
  for (const x of list.filter((x) => !have.has(x.s)).slice(0, 3)) {
    let [p] = await sql`select id, idle_since from tracker.players where steam_id = ${x.s}`;
    if (!p) {
      const past = await aliases(x.s);
      p = await sql.begin(async (q) => {
        const [made] = await q`insert into tracker.players (steam_id, nick) values (${x.s}, ${x.n}) on conflict (steam_id) do update set idle_since = null returning id, idle_since`;
        for (const a of [...past, { nick: x.n, at: new Date() }]) await q`insert into tracker.nicks (player_id, nick, first, last) values (${made.id}, ${a.nick}, ${a.at}, ${a.at}) on conflict (player_id, nick) do update set first = least(tracker.nicks.first, excluded.first)`;
        return made;
      });
    } else if (p.idle_since) await sql`update tracker.players set idle_since = null, visits_at = null where id = ${p.id}`;
    await sql`insert into tracker.lists (user_id, player_id) values (${clan}, ${p.id}) on conflict do nothing`;
  }
  // Отозвал согласие или ушёл из клана: больше не записываем, через неделю трекер его забудет
  const gone = await sql`delete from tracker.lists l using tracker.players p where p.id = l.player_id and l.user_id = ${clan} and p.steam_id <> all(${ids}::text[]) returning p.id`;
  if (gone.length) await sql`update tracker.players p set idle_since = now(), state = 'new', session_id = null, told = null, mark = null where id = any(${gone.map((x) => x.id)}::bigint[]) and idle_since is null and not exists (select 1 from tracker.lists where player_id = p.id)`;
  // Ссылку на BattleMetrics админ SPQR указал в карточке: она важнее того, что трекер подобрал сам по никам
  for (const x of list) if (x.b) await sql`update tracker.players set person = ${x.b}::bigint, person_how = 'hand', visits_at = null where steam_id = ${x.s} and person is distinct from ${x.b}::bigint and (person is null or person_how in ('nicks', 'nick', 'time')) and not exists (select 1 from tracker.players where person = ${x.b}::bigint)`;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return send({ error: "Нужен POST" }, 405);
  try {
    if (!await fromBot(req.headers.get("x-bot") ?? "")) return send({ error: "Нет доступа" }, 401);
    const raw = await req.text(), a = raw.length < 60_000 ? JSON.parse(raw) : null;
    const list: One[] = (Array.isArray(a?.people) ? a.people : []).slice(0, 200).filter((x: One) => /^7656119\d{10}$/.test(String(x?.s))).map((x: One) => ({ s: String(x.s), n: String(x.n ?? "").replaceAll("\u0000", "").trim().slice(0, 64) || String(x.s), b: /^\d{1,15}$/.test(String(x.b ?? "")) ? String(x.b) : null }));
    // Пустой список не присылают: это сбой, никого не убираем
    if (!list.length) return send({ error: "Неверный запрос" }, 400);
    const [c] = await sql`select v from tracker.settings where k = 'clan_user'`;
    if (!c) return send({ error: "Не настроено" }, 500);
    await keep(String(c.v), list);
    // Время входа берём у списка сервера, он знает его точно. Старше трёх минут не показываем: трекер мог остановиться
    const now = await sql`select p.steam_id as s, p.person::text as bm, nullif(p.mark->>'place', 'rust') as addr, p.mark->>'place' <> '' as rust, coalesce(nullif(s.label, ''), v.name) as name, coalesce(v.start, s.start) as since
      from tracker.players p left join tracker.sessions s on s.id = p.session_id and s.place = p.mark->>'place'
        left join lateral (select v.start, n.name from tracker.visits v join tracker.venues n on n.id = v.venue where v.person = p.person and n.addr = p.mark->>'place' and v.stop is null and v.seen > now() - interval '10 minutes' order by v.start desc limit 1) v on true
      where p.steam_id = any(${list.map((x) => x.s)}::text[]) and p.idle_since is null and p.checked > now() - interval '3 minutes'`;
    return send({ people: now.map((x) => ({ s: x.s, bm: x.bm, rust: x.rust === true, addr: x.addr || null, name: x.addr ? x.name ?? null : null, since: x.rust ? x.since : null })) });
  } catch (e) {
    console.error((e as Error)?.message ?? "error");
    return send({ error: "Не получилось" }, 500);
  }
});
