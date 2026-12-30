import dns from 'node:dns/promises';
import { ask, parseInfo, parsePlayers } from './a2s.mjs';
for (const host of ['long.rustoria.uk', 'long.eu.rustoria.co', 'eulong.rustoria.co', 'long.rustoria.co', 'eu-long.rustoria.co', '208.103.169.247']) {
  let ip;
  try { ip = (await dns.lookup(host, { family: 4 })).address; } catch { console.log('FAIL', host, 'нет в DNS'); continue; }
  for (const port of [28015, 28017, 28025]) {
    try {
      const info = parseInfo(await ask(ip, port, 'info', 2500));
      console.log('INFO', host, ip, port, JSON.stringify(info));
      for (let i = 0; i < 3; i++) { try { const l = parsePlayers(await ask(ip, port, 'players')); console.log('PLAYERS', l.length, JSON.stringify(l.slice(0, 25).map(x => x.nick))); break; } catch (e) { console.log('FAIL players', e.message); } }
    } catch (e) { console.log('FAIL', host, ip, port, e.message); }
  }
}
