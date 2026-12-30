// Опрос серверов Rust по протоколу Valve A2S (UDP).
import dgram from 'node:dgram';

const HEAD = Buffer.from([255, 255, 255, 255]);

export function ask(ip, port, kind, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const base = kind === 'info'
      ? Buffer.concat([HEAD, Buffer.from('TSource Engine Query\0', 'latin1')])
      : Buffer.concat([HEAD, Buffer.from('U')]);
    const parts = new Map();
    let retries = 0;
    const finish = (err, data) => { clearTimeout(timer); try { sock.close(); } catch {} err ? reject(err) : resolve(data); };
    const timer = setTimeout(() => finish(new Error('сервер не ответил')), timeout);
    const send = token => sock.send(token ? Buffer.concat([base, token]) : base, port, ip, e => e && finish(e));
    sock.on('error', finish);
    sock.on('message', (msg, from) => {
      if (from.address !== ip || msg.length < 5) return;
      let body = msg;
      if (msg.readInt32LE(0) === -2) { // ответ разбит на несколько пакетов
        if (msg.length < 12) return;
        parts.set(msg[9], msg.subarray(12));
        if (parts.size < msg[8]) return;
        body = Buffer.concat([...parts.keys()].sort((a, b) => a - b).map(i => parts.get(i)));
      }
      if (body[4] === 0x41) { // сервер просит повторить запрос с кодом
        if (++retries > 3) return finish(new Error('сервер не принял запрос'));
        parts.clear();
        return send(body.subarray(5, 9));
      }
      if (body[4] === (kind === 'info' ? 0x49 : 0x44)) finish(null, body);
    });
    send(kind === 'info' ? null : HEAD);
  });
}

function text(buf, at) {
  let end = buf.indexOf(0, at);
  if (end < 0) end = buf.length;
  return [buf.toString('utf8', at, end), end + 1];
}

export function parseInfo(b) {
  let at = 6, name, skip;
  [name, at] = text(b, at);
  for (let i = 0; i < 3; i++) [skip, at] = text(b, at);
  at += 2;
  let online = b[at], slots = b[at + 1];
  at += 7;
  [skip, at] = text(b, at);
  const flags = b[at++] ?? 0;
  let gamePort = 0, tags = '';
  if (flags & 0x80) { gamePort = b.readUInt16LE(at); at += 2; }
  if (flags & 0x10) at += 8;
  if (flags & 0x40) { at += 2; [skip, at] = text(b, at); }
  if (flags & 0x20) [tags, at] = text(b, at);
  // в основном поле помещается только 255, настоящий онлайн Rust пишет в теги
  online = Number(/(?:^|,)cp(\d+)/.exec(tags)?.[1] ?? online);
  slots = Number(/(?:^|,)mp(\d+)/.exec(tags)?.[1] ?? slots);
  return { name, online, slots, gamePort, tags };
}

export function parsePlayers(b) {
  const out = [];
  let at = 6, nick;
  while (at < b.length) {
    at += 1;
    [nick, at] = text(b, at);
    if (at + 8 > b.length) break;
    const secs = b.readFloatLE(at + 4);
    at += 8;
    if (nick.trim()) out.push({ nick: nick.trim(), secs: Number.isFinite(secs) && secs > 0 ? Math.round(secs) : 0 });
  }
  return out;
}
