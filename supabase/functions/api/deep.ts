// Глубокая проверка раз в 10 минут: часы, счётчики Rust и друзья на том же сервере.
import { sql } from "./core.ts";
import { each, friendIds, rustMinutes, rustStats, type Steam, steamInfo } from "./steam.ts";

const MIN = 60_000;
type Row = { id: string; steam_id: string; mins: number | null; deep_at: Date | null; stats_at: Date | null; friends: string[] | null; friends_at: Date | null };

export async function deepCheck(key: string, live: Map<string, Steam>, now: Date) {
  const rows = await sql<Row[]>`select id, steam_id, mins, deep_at, stats_at, friends, friends_at from tracker.players
    where deep_at is null or deep_at < now() - interval '9 minutes' order by deep_at nulls first limit 40`;
  await each([...rows], 4, async (p) => {
    const mins = await rustMinutes(p.steam_id, key);
    const since = p.deep_at ? now.getTime() - p.deep_at.getTime() : 0;
    const grown = mins && p.mins !== null ? mins.all - p.mins : 0;
    // Перерыв в проверках больше часа: рост есть, но когда именно играли, неизвестно
    if (grown > 0 && grown <= 24 * 60 && since < 60 * MIN) await hiddenSession(p.id, grown, now);

    const st = live.get(p.steam_id);
    if (!p.stats_at || grown > 0 || st?.addr || now.getTime() - p.stats_at.getTime() > 6 * 60 * MIN) {
      const stats = await rustStats(p.steam_id, key);
      if (Object.keys(stats).length) {
        await sql`insert into tracker.stats_log (player_id, day, base, data, mins) values (${p.id}, (now() at time zone 'Europe/Moscow')::date, ${sql.json(stats)}, ${sql.json(stats)}, ${mins?.all ?? null})
          on conflict (player_id, day) do update set data = excluded.data, mins = coalesce(excluded.mins, tracker.stats_log.mins)`;
      }
      await sql`update tracker.players set stats_at = ${now} where id = ${p.id}`;
    }
    if (st?.addr) await mates(p, st.addr, key, Math.min(15, Math.round(since / MIN)), now);
    await sql`update tracker.players set mins = coalesce(${mins?.all ?? null}, mins), deep_at = ${now} where id = ${p.id}`;
  });
  await sql`delete from tracker.stats_log where day < now() - interval '180 days'`;
}

// Счётчик часов вырос, а в Rust человека не было видно: он играл невидимкой или со скрытым статусом
async function hiddenSession(playerId: string, grown: number, now: Date) {
  const start = new Date(now.getTime() - grown * MIN);
  const [seen] = await sql`select 1 from tracker.sessions where player_id = ${playerId} and place <> 'hours' and last > ${new Date(start.getTime() - 12 * MIN)} limit 1`;
  if (seen) return;
  const [prev] = await sql`select id, last from tracker.sessions where player_id = ${playerId} and place = 'hours' order by last desc limit 1`;
  if (prev && start.getTime() - prev.last.getTime() <= 20 * MIN) await sql`update tracker.sessions set last = ${now} where id = ${prev.id}`;
  else await sql`insert into tracker.sessions (player_id, place, label, start, last) values (${playerId}, 'hours', '', ${start}, ${now})`;
}

// Друзья Steam, замеченные на том же сервере в то же время: вероятная команда
async function mates(p: Row, addr: string, key: string, minutes: number, now: Date) {
  let ids = p.friends;
  if (!p.friends_at || now.getTime() - p.friends_at.getTime() > 24 * 60 * MIN) {
    ids = await friendIds(p.steam_id, key) ?? p.friends;
    await sql`update tracker.players set friends = ${ids ? sql.json(ids) : null}, friends_at = ${now} where id = ${p.id}`;
  }
  if (!ids?.length) return;
  for (const f of (await steamInfo(ids, key, new Set()).catch(() => new Map<string, Steam>())).values()) {
    if (f.addr !== addr) continue;
    await sql`insert into tracker.mates (player_id, steam_id, nick, avatar, first, last, minutes) values (${p.id}, ${f.id}, ${f.nick}, ${f.avatar}, ${now}, ${now}, ${minutes})
      on conflict (player_id, steam_id) do update set nick = excluded.nick, avatar = excluded.avatar, last = excluded.last, minutes = tracker.mates.minutes + excluded.minutes`;
  }
}
