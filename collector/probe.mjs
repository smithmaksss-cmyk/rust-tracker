import dns from 'node:dns/promises';
import { ask, parseInfo, parsePlayers } from './a2s.mjs';
for (const host of ['208.103.169.247', 'long.eueast.rustoria.co']) {
  try {
    const ip = (await dns.lookup(host, { family: 4 })).address;
    const info = parseInfo(await ask(ip, 28015, 'info'));
    console.log('INFO', host, ip, JSON.stringify(info));
    const list = parsePlayers(await ask(ip, 28015, 'players'));
    console.log('PLAYERS', list.length, JSON.stringify(list.slice(0, 60)));
  } catch (e) { console.log('FAIL', host, e.message); }
}
