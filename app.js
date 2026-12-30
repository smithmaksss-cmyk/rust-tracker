'use strict';
const API = 'https://rlhlyzhqyvzfaqqrbokh.supabase.co/functions/v1/api';
const HOUR = 3_600_000, DAY = 24 * HOUR, STALE = 10 * 60_000;
const app = document.getElementById('app');

// ---------- Мелочи ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
let token = store.get('tracker-token') || '';
const setToken = t => { token = t; store.set('tracker-token', t || null); };

let toastTimer;
function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 5000);
}
async function call(action, args = {}) {
  let r, body;
  try {
    r = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token }, body: JSON.stringify({ action, ...args }) });
    body = await r.json();
  } catch { throw new Error('Нет связи с сервером трекера'); }
  if (r.status === 401 && token && !['login', 'setup'].includes(action)) { setToken(''); render(); }
  if (!r.ok) throw new Error(body.error || 'Ошибка сервера');
  return body;
}
const plural = (n, a, b, c) => { const d = n % 100, e = n % 10; return d > 10 && d < 20 ? c : e === 1 ? a : e > 1 && e < 5 ? b : c; };
function span(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return 'меньше минуты';
  if (m < 60) return `${m} мин`;
  return `${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ''}`;
}
const hours = ms => ms ? `${(ms / HOUR).toLocaleString('ru', { maximumFractionDigits: ms < 10 * HOUR ? 1 : 0 })} ч` : '0 ч';
function ago(t) {
  const ms = Date.now() - new Date(t);
  if (ms < 60_000) return 'только что';
  if (ms < DAY) return `${span(ms - ms % (ms > 3 * HOUR ? HOUR : 60_000))} назад`;
  const d = Math.floor(ms / DAY);
  return `${d} ${plural(d, 'день', 'дня', 'дней')} назад`;
}
const time = t => new Date(t).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
const date = t => new Date(t).toLocaleDateString('ru', { day: 'numeric', month: 'long', ...(new Date(t).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });

const PRESENCE = { 'Connecting to a server': 'заходит на сервер', 'Exploring a monument': 'на монументе' };
const placeText = s => s.label || 'Сервер скрыт';
function stateOf(p, session) {
  if (p.checked && Date.now() - new Date(p.checked) > STALE) return { text: 'Нет свежих данных', sub: `проверен ${ago(p.checked)}` };
  switch (p.state) {
    case 'rust': return { live: true, text: session?.label || 'Играет, сервер скрыт', sub: [session?.start && `уже ${span(new Date(p.checked) - new Date(session.start))}`, PRESENCE[p.presence]].filter(Boolean).join(', ') };
    case 'menu': return { live: true, text: 'В главном меню Rust', sub: '' };
    case 'other': return { text: 'В другой игре', sub: p.last_rust ? `в Rust был ${ago(p.last_rust)}` : '' };
    case 'online': return { text: 'В Steam, не в Rust', sub: p.last_rust ? `в Rust был ${ago(p.last_rust)}` : '' };
    case 'hidden': return { text: 'Профиль закрыт', sub: 'Steam не показывает игру' };
    case 'offline': return { text: 'Не в сети', sub: p.last_rust ? `в Rust был ${ago(p.last_rust)}` : '' };
    default: return { text: 'Статус неизвестен', sub: '' };
  }
}
const face = p => p.avatar ? `<img class="face" src="${esc(p.avatar)}" alt="" loading="lazy">` : '<span class="face"></span>';
const stateHtml = s => `<div class="state ${s.live ? 'live' : ''}"><span class="dot"></span><div class="cut"><div class="what cut">${esc(s.text)}</div>${s.sub ? `<div class="sub cut">${esc(s.sub)}</div>` : ''}</div></div>`;
const inside = (s, from, to) => Math.max(0, Math.min(new Date(s.last), to) - Math.max(new Date(s.start), from));

// ---------- Состояние ----------
let data = null, group = '', kills = null, found = null;
const route = () => location.hash.replace(/^#\/?/, '').split('/');

function shell(tab, html) {
  const link = (id, text) => `<a href="#/${id}" ${tab === id ? 'aria-current="page"' : ''}>${text}</a>`;
  app.innerHTML = `<header>
    <a class="brand" href="#/">Трекер Rust</a>
    <nav>${link('', 'Игроки')}${link('servers', 'Серверы')}${link('kills', 'Кто меня убил')}${link('settings', 'Настройки')}</nav>
    <div class="sync"><span id="sync"></span><button data-act="poll">Проверить сейчас</button></div>
  </header><main>${html}</main>`;
  syncText();
}
function syncText() {
  const el = document.getElementById('sync');
  if (!el || !data) return;
  const old = !data.lastPoll || Date.now() - new Date(data.lastPoll) > STALE;
  el.textContent = data.problems[0] || (data.lastPoll ? `Проверено ${ago(data.lastPoll)}` : 'Проверок ещё не было');
  el.classList.toggle('warn', !!data.problems[0] || old);
}

// ---------- Вход ----------
function loginView() {
  const code = route()[0] === 'setup' ? route()[1] || '' : '';
  document.title = 'Вход · Трекер Rust';
  app.innerHTML = code
    ? `<form class="login" data-form="setup"><h1>Придумайте пароль</h1><p class="dim">Не короче 10 символов. С ним будете входить вы и тот, кому вы его дадите.</p>
       <input type="hidden" name="code" value="${esc(code)}"><label>Пароль<input name="password" type="password" minlength="10" autocomplete="new-password" required autofocus></label><button class="main">Сохранить и войти</button></form>`
    : `<form class="login" data-form="login"><h1>Трекер Rust</h1><label>Пароль<input name="password" type="password" autocomplete="current-password" required autofocus></label><button class="main">Войти</button></form>`;
}

// ---------- Игроки ----------
const findForm = (q = '') => `<form class="bar find" data-form="find"><label class="grow">Ник, ссылка на профиль Steam или SteamID<input name="q" type="search" value="${esc(q)}" autocomplete="off" required></label><button class="main">Найти игрока</button></form>`;

function playersView() {
  document.title = 'Трекер Rust';
  const groups = [...new Set(data.players.map(p => p.grp).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'));
  if (!groups.includes(group)) group = '';
  shell('', `<h1>Игроки Rust</h1><br>${findForm()}
    ${data.players.length ? `<div class="split"><h2>Записываю историю</h2>${groups.length ? `<select id="grp" aria-label="Группа"><option value="">Все группы</option>${groups.map(g => `<option ${g === group ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>` : ''}</div><div id="list"></div>`
    : '<div class="note"><p>Найдите игрока и откройте его профиль. Нажмите «Записывать историю», и трекер начнёт сохранять, когда он играет и какие ники берёт.</p></div>'}`);
  listView();
}
function listView() {
  const box = document.getElementById('list');
  if (!box) return;
  const now = Date.now(), from = now - DAY, recent = Map.groupBy(data.recent, s => s.player_id);
  const rank = p => (p.state === 'rust' ? 0 : p.state === 'menu' ? 1 : 2);
  const list = data.players.map(p => ({ ...p, ses: recent.get(p.id) || [] })).filter(p => !group || p.grp === group)
    .sort((a, b) => rank(a) - rank(b) || new Date(b.last_rust || 0) - new Date(a.last_rust || 0) || a.nick.localeCompare(b.nick, 'ru'));
  box.innerHTML = `<div class="axis"><span></span><span></span><span></span><span class="span"><span>${time(from)} вчера</span><span>Игра за сутки</span><span>сейчас</span></span><span class="right">7 дней</span></div>
  <ul class="rows">${list.map(p => {
    const bars = p.ses.filter(s => new Date(s.last) > from).map(s => ({ left: Math.max(0, (new Date(s.start) - from) / DAY * 100), wide: inside(s, from, now) / DAY * 100, s }));
    return `<li><a class="row" href="#/p/${p.steam_id}">${face(p)}
      <div class="cut"><div class="name cut">${esc(p.nick)}</div><div class="sub cut">${esc(p.grp)}</div></div>
      ${stateHtml(stateOf(p, p.ses.find(s => s.id === p.session_id)))}
      <div class="day" role="img" aria-label="За сутки ${hours(bars.reduce((n, b) => n + inside(b.s, from, now), 0))}">${bars.map(b => `<i data-left="${b.left.toFixed(2)}" data-wide="${b.wide.toFixed(2)}" title="${time(b.s.start)}–${time(b.s.last)}, ${esc(placeText(b.s))}"></i>`).join('')}</div>
      <div class="right num">${hours(p.ses.reduce((n, s) => n + inside(s, now - 7 * DAY, now), 0))}</div></a></li>`;
  }).join('')}</ul>`;
  // стиль ставим из кода: политика безопасности страницы запрещает его в разметке
  for (const i of box.querySelectorAll('.day i')) { i.style.left = `${i.dataset.left}%`; i.style.width = `${i.dataset.wide}%`; }
}

// ---------- Поиск ----------
function searchView(q) {
  document.title = `${q} · Трекер Rust`;
  const row = p => `<li><a class="row hit" href="#/p/${p.id}">${face(p)}<div class="cut"><div class="name cut">${esc(p.nick)}</div>${p.aka ? `<div class="sub cut">также ${esc(p.aka)}</div>` : ''}</div>${stateHtml(stateOf({ ...p, checked: null }))}</a></li>`;
  const { mine, steam, problem } = found;
  shell('', `<h1>Поиск игрока</h1><br>${findForm(q)}
    ${mine.length ? `<h2>Уже в трекере</h2><ul class="rows">${mine.map(row).join('')}</ul>` : ''}
    ${steam.length ? `<h2>Найдены в Steam</h2><p class="dim">Кто сейчас в Rust, стоит первым. Если нужного человека нет, вставьте ссылку на его профиль Steam.</p><ul class="rows">${steam.map(row).join('')}</ul>` : ''}
    ${problem ? `<br><p class="warn">${esc(problem)}</p>` : !mine.length && !steam.length ? '<p>Никого с таким ником не нашлось. Попробуйте вставить ссылку на профиль Steam.</p>' : ''}`);
}

// ---------- Страница игрока ----------
let current = null;
const n0 = v => Number(v).toLocaleString('ru', { maximumFractionDigits: 0 });
function factsHtml(s) {
  const x = s.stats || {}, facts = [];
  if (s.hours !== null) facts.push(['Часов в Rust', n0(s.hours)]);
  if (s.hours2w !== null) facts.push(['За 2 недели', `${n0(s.hours2w)} ч`]);
  if (x.kill_player !== undefined) facts.push(['Убийств', n0(x.kill_player)]);
  if (x.deaths) { facts.push(['Смертей', n0(x.deaths)]); if (x.kill_player !== undefined) facts.push(['Убийств на смерть', (x.kill_player / x.deaths).toLocaleString('ru', { maximumFractionDigits: 2 })]); }
  if (x.bullet_hit_player && x.headshot !== undefined) facts.push(['Попаданий в голову', `${n0(x.headshot / x.bullet_hit_player * 100)}%`]);
  if (x.harvested_wood) facts.push(['Добыто дерева', n0(x.harvested_wood)]);
  if (x.harvested_stones) facts.push(['Добыто камня', n0(x.harvested_stones)]);
  const bans = [s.vac ? `VAC: ${s.vac}` : '', s.gameBans ? `игровых: ${s.gameBans}` : ''].filter(Boolean).join(', ');
  facts.push(['Баны', bans ? `<span class="warn">${bans}${s.banDays !== null ? `, последний ${n0(s.banDays)} ${plural(s.banDays, 'день', 'дня', 'дней')} назад` : ''}</span>` : s.gameBans === null ? 'VAC нет' : 'нет']);
  const year = /\d{4}/.exec(s.since)?.[0];
  if (year) facts.push(['Аккаунт Steam', `с ${year} года`]);
  return `<table class="facts"><tbody>${facts.map(([k, v]) => `<tr><td class="dim">${k}</td><td class="end">${v}</td></tr>`).join('')}</tbody></table>
    ${s.hours === null ? `<p class="sub">${data.hasKey ? 'Часы и статистику игрок скрыл в Steam.' : 'Часы и статистика появятся, когда вы добавите ключ Steam <a href="#/settings">в настройках</a>.'}</p>` : ''}`;
}
function playerView(r) {
  current = r;
  const p = r.player, s = r.steam, id = p?.steam_id || s.id, nick = p?.nick || s.nick, now = Date.now(), week = now - 7 * DAY;
  document.title = `${nick} · Трекер Rust`;
  const st = p ? stateOf({ ...p, last_rust: r.sessions[0]?.last }, r.sessions.find(x => x.id === p.session_id)) : stateOf({ state: s.presence === 'Main menu' && s.state === 'rust' ? 'menu' : s.state, presence: s.presence }, { label: s.label });
  const total = r.sessions.reduce((n, x) => n + inside(x, week, now), 0);
  const places = [...Map.groupBy(r.sessions.filter(x => x.place !== 'rust'), x => x.place).values()].map(l => ({ label: l[0].label, ms: l.reduce((n, x) => n + (new Date(x.last) - new Date(x.start)), 0) })).sort((a, b) => b.ms - a.ms);
  const pic = { avatar: s?.avatar || p?.avatar };
  shell('', `<div class="who">${face(pic)}<div class="text"><h1>${esc(nick)}</h1><div class="sub">${p ? [p.grp && esc(p.grp), `история с ${date(p.created)}`].filter(Boolean).join(', ') : 'История не записывается'}</div></div>
      <div class="links">${p ? '' : '<button class="main" data-act="follow">Записывать историю</button>'}<a class="button" href="https://steamcommunity.com/profiles/${id}" target="_blank" rel="noopener noreferrer">Steam</a><button data-act="copy">Скопировать ссылку</button></div></div>
    <br>${stateHtml(st)}<br>
    ${r.problem ? `<p class="warn">${esc(r.problem)}. Показаны последние сохранённые данные.</p>` : ''}
    ${(p ? p.state === 'hidden' : s.state === 'hidden') ? '<div class="note"><p>Профиль Steam закрыт, поэтому игра и сервер не видны. Смену ника трекер всё равно заметит.</p></div>' : ''}
    <div class="cols"><section>
      ${p ? `<h2>Когда играет</h2>${r.sessions.length ? '<div class="scroll"><div class="heat" id="heat"></div></div><p class="sub" id="heatnote"></p>' : '<p class="dim">Сеансов пока нет. Первый появится, когда человек зайдёт в Rust.</p>'}
      ${r.sessions.length ? `<h2>Сеансы</h2><p class="dim">За 7 дней ${hours(total)}</p>${sessionsHtml(r.sessions, p.session_id)}` : ''}
      ${places.length ? `<h2>Где играет</h2><table><tbody>${places.map(x => `<tr><td>${esc(x.label)}</td><td class="end num">${hours(x.ms)}</td></tr>`).join('')}</tbody></table>` : ''}`
      : '<h2>История игры</h2><p>Steam не хранит, когда человек играл. Нажмите «Записывать историю»: с этого момента трекер будет сам сохранять каждый сеанс, даже если игрок сменит ник.</p>'}
    </section><section>
      ${s ? `<h2>Rust и аккаунт</h2>${factsHtml(s)}` : ''}
      <h2>Ники</h2><table><tbody>${(r.nicks.length ? r.nicks : [{ nick }]).map(n => `<tr><td>${esc(n.nick)}</td><td class="end dim num">${n.nick === nick ? 'сейчас' : `с ${date(n.first)}`}</td></tr>`).join('')}</tbody></table>
      ${p ? `<h2>Заметки</h2><form class="stack" data-form="save">
        <label>Группа<input name="grp" value="${esc(p.grp)}" maxlength="40" autocomplete="off"></label>
        <label>Заметка<textarea name="note" maxlength="2000">${esc(p.note)}</textarea></label>
        <div class="links"><button class="main">Сохранить</button><button type="button" class="plain" data-act="remove">Удалить историю</button></div></form>` : ''}
    </section></div>`);
  if (p && r.sessions.length) heatView({ sessions: r.sessions, created: p.created });
}
function sessionsHtml(list, openId) {
  const shown = list.slice(0, 60);
  return `<div class="scroll"><table><thead><tr><th>День</th><th>Время</th><th>Длительность</th><th>Сервер</th></tr></thead><tbody>${shown.map((s, i) => {
    const d = date(s.start), open = s.id === openId, next = !open && date(s.last) !== d;
    return `<tr><td class="num">${i && date(shown[i - 1].start) === d ? '' : d}</td><td class="num">${time(s.start)}–${open ? 'сейчас' : time(s.last) + (next ? ` <span class="dim">${date(s.last)}</span>` : '')}</td><td class="num">${span(new Date(s.last) - new Date(s.start))}</td><td class="${s.label ? '' : 'dim'}">${esc(placeText(s))}</td></tr>`;
  }).join('')}</tbody></table></div>${list.length > shown.length ? `<p class="sub">Показаны последние ${shown.length} из ${list.length}.</p>` : ''}`;
}
function heatView(p) {
  const from = Math.max(Date.now() - 28 * DAY, +new Date(p.created)), cells = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const s of p.sessions) {
    let t = Math.max(+new Date(s.start), from);
    const end = +new Date(s.last);
    while (t < end) {
      const d = new Date(t), next = Math.min(end, +new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1));
      cells[(d.getDay() + 6) % 7][d.getHours()] += next - t;
      t = next;
    }
  }
  const max = Math.max(...cells.flat(), 1), days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const box = document.getElementById('heat');
  box.innerHTML = '<span></span>' + Array.from({ length: 24 }, (_, h) => `<span>${h % 6 ? '' : h}</span>`).join('') +
    cells.map((r, d) => `<span>${days[d]}</span>` + r.map((v, h) => `<b data-v="${v ? (0.18 + 0.82 * v / max).toFixed(2) : 0}" title="${days[d]}, ${h}:00, всего ${v ? span(v) : 'не играл'}"></b>`).join('')).join('');
  for (const b of box.querySelectorAll('b')) if (b.dataset.v !== '0') b.style.background = `rgb(163 196 92 / ${b.dataset.v})`;
  const n = Math.ceil((Date.now() - from) / DAY);
  document.getElementById('heatnote').textContent = `Чем ярче клетка, тем чаще человек играет в этот час. Время ваше, данные за ${n} ${plural(n, 'день', 'дня', 'дней')}.`;
}

// ---------- Серверы ----------
function serversView() {
  document.title = 'Серверы · Трекер Rust';
  const live = data.players.filter(p => p.state === 'rust').map(p => ({ p, s: data.recent.find(s => s.id === p.session_id) }));
  const at = s => live.filter(x => x.s && x.s.place === `${s.ip}:${s.port}`).map(x => x.p);
  const hidden = live.filter(x => !x.s || x.s.place === 'rust').map(x => x.p);
  const people = l => l.map(p => `<a href="#/p/${p.steam_id}">${esc(p.nick)}</a>`).join(', ');
  shell('servers', `<h1>Серверы</h1><br>
    ${data.hasKey ? '' : '<div class="note"><p>Онлайн серверов появится после того, как вы добавите ключ Steam <a href="#/settings">в настройках</a>.</p></div>'}
    <div class="scroll"><table><thead><tr><th>Сервер</th><th>Адрес</th><th class="end">Онлайн</th><th>Ваши игроки</th><th></th></tr></thead><tbody>
    ${data.servers.map(s => `<tr><td>${esc(s.name)}</td><td class="dim num">${esc(s.host)}:${s.port}</td><td class="end num">${s.up === null || !data.hasKey ? '—' : s.up ? `${s.online} из ${s.slots}` : 'не отвечает'}</td><td>${people(at(s)) || '<span class="dim">никого</span>'}</td><td class="end"><button class="plain" data-act="server_remove" data-id="${s.id}">Удалить</button></td></tr>`).join('')}
    </tbody></table></div>${hidden.length ? `<br><p>Играют, но сервер скрыт: ${people(hidden)}</p>` : ''}
    <h2>Добавить сервер</h2><form class="bar" data-form="server_add"><label class="grow">Адрес, по которому вы заходите в игру<input name="address" placeholder="long.rustoria.uk:28010" autocomplete="off" required></label><button class="main">Добавить сервер</button></form>`);
}

// ---------- Кто меня убил ----------
function killsView() {
  document.title = 'Кто меня убил · Трекер Rust';
  const have = new Map(data.players.map(p => [p.steam_id, p]));
  shell('kills', `<h1>Кто меня убил</h1><br>
    <p>Rust пишет в свой лог ник и SteamID каждого, кто вас убил. Выберите этот файл, и вы сможете открыть профиль любого убийцы.</p>
    <p class="dim">Где искать: Steam → Библиотека → правой кнопкой на Rust → Управление → Просмотреть локальные файлы → output_log.txt. Файл читается прямо в браузере и никуда не отправляется. Rust начинает лог заново при каждом запуске игры.</p>
    <label class="button"><input id="log" type="file" accept=".txt" hidden>Выбрать output_log.txt</label><br><br>
    ${kills ? kills.length ? `<table><thead><tr><th>Ник</th><th>Убил вас</th><th></th></tr></thead><tbody>${kills.map(k => `<tr><td>${esc(k.nick)}<div class="sub num">${k.id}</div></td><td class="num">${k.n} ${plural(k.n, 'раз', 'раза', 'раз')}</td><td class="end">${have.has(k.id) ? `<a href="#/p/${k.id}">Профиль</a>` : `<a href="#/p/${k.id}">Профиль</a> <button data-act="add_killer" data-id="${k.id}">Записывать историю</button>`}</td></tr>`).join('')}</tbody></table>` : '<div class="note"><p>В этом файле нет смертей от игроков.</p></div>' : ''}`);
}
async function readLog(file) {
  const found = new Map();
  for (const m of (await file.text()).matchAll(/You died:?[ \t]+(?:[^\r\n]*?\bby[ \t]+)?([^\r\n]+?)[ \t]*[([](7656119\d{10})[)\]]/gi)) {
    const k = found.get(m[2]) || { id: m[2], n: 0 };
    k.n++; k.nick = m[1]; found.set(m[2], k);
  }
  kills = [...found.values()].sort((a, b) => b.n - a.n);
  killsView();
}

// ---------- Настройки ----------
function settingsView() {
  document.title = 'Настройки · Трекер Rust';
  const verdict = !data.hasKey ? '' : !data.addrTotal ? 'Пока никто из ваших игроков не был в Rust, проверить нечего.'
    : data.addrSeen ? `Steam показал сервер в ${data.addrSeen} из ${data.addrTotal} проверок.` : `Steam ни разу не показал сервер за ${data.addrTotal} ${plural(data.addrTotal, 'проверку', 'проверки', 'проверок')}.`;
  shell('settings', `<h1>Настройки</h1>
    <h2>Ключ Steam</h2>
    <p>С ключом трекер спрашивает у Steam, на каком сервере играет человек, и показывает онлайн серверов, часы в Rust, убийства и смерти. Без ключа видно только, что он в Rust.</p>
    <p class="dim">Ключ бесплатный: <a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noopener noreferrer">steamcommunity.com/dev/apikey</a>. В поле домена впишите любое имя. Сохранённый ключ сайт больше никому не показывает.</p>
    ${verdict ? `<div class="note"><p>Ключ сохранён. ${verdict}</p></div>` : ''}
    <form class="bar" data-form="steam_key"><label class="grow">${data.hasKey ? 'Новый ключ' : 'Ключ'}<input name="key" type="password" autocomplete="off" spellcheck="false" required></label><button class="main">Сохранить ключ</button>${data.hasKey ? '<button type="button" class="plain" data-act="drop_key">Удалить ключ</button>' : ''}</form>
    <h2>Пароль</h2><p>После смены пароля все устройства, кроме этого, выйдут из трекера.</p>
    <form class="bar" data-form="password"><label class="grow">Новый пароль, не короче 10 символов<input name="password" type="password" minlength="10" autocomplete="new-password" required></label><button>Сменить пароль</button></form>
    <br><button class="plain" data-act="logout">Выйти на этом устройстве</button>`);
}

// ---------- Работа страницы ----------
const views = { '': playersView, servers: serversView, kills: killsView, settings: settingsView };
let turn = 0;
async function render() {
  const mine = ++turn, [tab, id] = route();
  if (tab === 'setup' || !token) return loginView();
  try {
    if (!data) { app.innerHTML = '<p class="dim"><br>Загрузка…</p>'; data = await call('overview'); }
    if (tab === 'p') { app.querySelector('main')?.setAttribute('aria-busy', 'true'); const p = await call('profile', { id }); if (mine === turn) playerView(p); }
    else if (tab === 'search') {
      const q = decodeURIComponent(id || '');
      shell('', `<h1>Поиск игрока</h1><br>${findForm(q)}<p class="dim">Ищу в Steam…</p>`);
      const r = await call('search', { q });
      if (mine !== turn) return;
      if (r.open) return void location.replace(`#/p/${r.open}`);
      found = r; searchView(q);
    }
    else if (mine === turn) (views[tab] || playersView)();
  } catch (e) {
    if (mine !== turn || !token) return;
    if (data) shell('', `<h1>Не получилось открыть</h1><br><p>${esc(e.message)}</p>`);
    else app.innerHTML = `<div class="login"><h1>Не получилось загрузить</h1><p>${esc(e.message)}</p><button data-act="retry">Повторить</button></div>`;
  }
}
async function refresh() {
  if (!token || !data || document.hidden) return;
  try { data = await call('overview'); } catch { return syncText(); }
  const [tab] = route();
  syncText();
  if (tab === '') { if (document.getElementById('list')) listView(); }
  else if (tab === 'servers' && !document.activeElement?.closest('form')) serversView();
}
const forms = {
  async setup(f) { setToken((await call('setup', f)).token); data = null; history.replaceState(null, '', '#/'); await render(); },
  async login(f) { setToken((await call('login', f)).token); data = null; await render(); },
  async find(f) { const next = `#/search/${encodeURIComponent(f.q.trim())}`; if (location.hash === next) await render(); else location.hash = next; },
  async save(f) { await call('save', { ...f, id: current.player.id }); data = await call('overview'); await render(); toast('Сохранено'); },
  async server_add(f) { await call('server_add', f); data = await call('overview'); serversView(); },
  async steam_key(f) { await call('steam_key', f); data = await call('overview'); settingsView(); toast('Ключ сохранён'); },
  async password(f) { setToken((await call('password', f)).token); settingsView(); toast('Пароль изменён'); },
};
const acts = {
  async poll() { await call('poll'); data = await call('overview'); await render(); },
  async copy() { await navigator.clipboard.writeText(location.href); toast('Ссылка скопирована'); },
  async follow() { await call('follow', { id: current.steam.id }); data = await call('overview'); await render(); toast('История записывается'); },
  async remove() { if (!confirm(`Удалить всю записанную историю игрока ${current.player.nick}? Вернуть её не получится.`)) return; await call('remove', { id: current.player.id }); data = await call('overview'); await render(); },
  async server_remove(b) { await call('server_remove', { id: b.dataset.id }); data = await call('overview'); serversView(); },
  async add_killer(b) { await call('follow', { id: b.dataset.id, grp: 'Убийцы' }); data = await call('overview'); killsView(); toast('Добавлен в группу «Убийцы»'); },
  async drop_key() { await call('steam_key', { key: '' }); data = await call('overview'); settingsView(); },
  async logout() { await call('logout').catch(() => {}); setToken(''); data = null; await render(); },
  async retry() { await render(); },
};
async function guarded(button, fn) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try { await fn(); } catch (e) { toast(e.message); } finally { if (button) button.disabled = false; }
}
document.addEventListener('submit', e => { e.preventDefault(); const f = e.target; guarded(f.querySelector('button.main, button:not([type])'), () => forms[f.dataset.form](Object.fromEntries(new FormData(f)))); });
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) guarded(b, () => acts[b.dataset.act](b)); });
document.addEventListener('change', e => { if (e.target.id === 'grp') { group = e.target.value; listView(); } if (e.target.id === 'log' && e.target.files[0]) readLog(e.target.files[0]); });
addEventListener('hashchange', () => { scrollTo(0, 0); render(); });
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 60_000);
setInterval(syncText, 20_000);
render();
