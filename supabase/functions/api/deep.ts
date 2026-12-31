// Подробная статистика. Записывается, только когда кто-то открыл страницу игрока: данные Steam для неё уже загружены.
import { sql } from "./core.ts";
import type { fullProfile } from "./steam.ts";

export async function record(playerId: string, s: Awaited<ReturnType<typeof fullProfile>>) {
  if (Object.keys(s.stats).length) {
    await sql`insert into tracker.stats_log (player_id, day, base, data) values (${playerId}, (now() at time zone 'Europe/Moscow')::date, ${sql.json(s.stats)}, ${sql.json(s.stats)})
      on conflict (player_id, day) do update set data = excluded.data`;
    await sql`delete from tracker.stats_log where player_id = ${playerId} and day < now() - interval '180 days'`;
  }
  // Друзья Steam, замеченные на том же сервере: вероятная команда
  if (s.addr) for (const f of s.friends.filter((f) => f.addr === s.addr)) {
    await sql`insert into tracker.mates (player_id, steam_id, nick, avatar, first, last) values (${playerId}, ${f.id}, ${f.nick}, ${f.avatar}, now(), now())
      on conflict (player_id, steam_id) do update set nick = excluded.nick, avatar = excluded.avatar, last = excluded.last`;
  }
}
