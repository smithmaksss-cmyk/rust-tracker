'use strict';
const API = 'https://rlhlyzhqyvzfaqqrbokh.supabase.co/functions/v1/api', SPQR = '/SPQR/', SPQR_KEY = 'sb-caevkajdjnblyrrhlvgp-auth-token';
const HOUR = 3_600_000, DAY = 24 * HOUR, STALE = 10 * 60_000;
const app = document.getElementById('app');

// ---------- Мелочи ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
let token = store.get('tracker-token') || '';
const setToken = t => { token = t; store.set('tracker-token', t || null); if (t) store.set('tracker-out', null); };
let scope = store.get('tracker-list') === 'all' ? 'all' : 'mine'; // какой список открыт: свой или общий

let toastTimer;
function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 5000);
}
async function call(action, args = {}) {
  let r, body;
  try {
    r = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token }, body: JSON.stringify({ action, scope, ...args }) });
    body = await r.json();
  } catch { throw new Error('Нет связи с сервером трекера'); }
  if (r.status === 401 && token && action !== 'shared') { setToken(''); data = null; render(); toast(body.error); }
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

const PRESENCE = { 'Exploring a monument': 'на монументе' };
const placeText = s => s.label || (s.place === 'hours' ? 'Примерно, по счётчику часов' : 'Сервер скрыт');
function stateOf(p, session) {
  if (p.checked && Date.now() - new Date(p.checked) > STALE) return { kind: 'none', pill: 'Нет данных', text: `проверен ${ago(p.checked)}` };
  const was = p.last_rust ? `был ${ago(p.last_rust)}` : '';
  switch (p.state) {
    case 'rust': return { kind: 'rust', pill: 'В Rust', text: session?.label || 'Сервер скрыт', sub: [session?.start && span(Math.max(0, Date.now() - new Date(session.start))), PRESENCE[p.presence]].filter(Boolean).join(', ') };
    case 'menu': return { kind: 'rust', pill: /queue/i.test(p.presence) ? 'В очереди на сервер' : 'В меню Rust', text: '' };
    case 'other': return { kind: 'game', pill: 'В другой игре', text: p.title || was, sub: p.title && p.title_since && Date.now() - new Date(p.title_since) >= 60_000 ? `${p.title_min ? 'больше ' : ''}${span(Date.now() - new Date(p.title_since))}` : '' };
    case 'online': return { kind: 'on', pill: 'В сети', text: was };
    case 'hidden': return { kind: 'none', pill: 'Профиль закрыт', text: was };
    case 'offline': return { kind: 'off', pill: 'Не в сети', text: was };
    default: return { kind: 'none', pill: 'Неизвестно', text: '' };
  }
}
const face = p => p.avatar ? `<img class="face" src="${esc(p.avatar)}" alt="" loading="lazy">` : '<span class="face"></span>';
const pillHtml = s => `<span class="status status-${s.kind}"><span>${esc(s.pill)}</span></span>`;
const whereHtml = s => `${s.text ? `<span class="cut ${s.kind === 'rust' ? '' : 'dim'}">${esc(s.text)}</span>` : ''}${s.sub ? `<span class="sub">${esc(s.sub)}</span>` : ''}`;
const stateHtml = s => `<div class="state">${pillHtml(s)}${whereHtml(s)}</div>`;
const ICONS = {
  players: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.4a3.5 3.5 0 0 1 0 6.2M18 14.4c2.2.8 3.5 2.8 3.5 5.6',
  squads: 'M6 21.5V2.5M6 4h13l-3.5 4.5L19 13H6', events: 'M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17zM12 7.500V12l3 2',
  servers: 'M4 6c0-1.400 3.600-2.500 8-2.500s8 1.100 8 2.500-3.600 2.500-8 2.500S4 7.400 4 6zM4 6v12c0 1.400 3.600 2.500 8 2.500s8-1.100 8-2.500V6M4 12c0 1.400 3.600 2.500 8 2.500s8-1.100 8-2.500',
  kills: 'M4 3.5l11.5 11.5M20 3.5L8.5 15M13 17.5l4.5-4.5M11 17.5L6.5 13M15.750 15.250l4 4.250M8.250 15.250l-4 4.250',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM9 14.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  ext: 'M9 5H5v14h14v-4M13 5h6v6M19 5l-9 9', copy: 'M9 9h11v11H9zM5.5 15H4V4h11v1.5', redo: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v4.5h4.5', more: 'M5 12h.01M12 12h.01M19 12h.01', down: 'M6 9l6 6 6-6',
  back: 'M19 12H5M11 6l-6 6 6 6', dev: 'M9 3h6M10 3v6L4.700 18.200A1.900 1.900 0 0 0 6.300 21h11.400a1.900 1.900 0 0 0 1.600-2.800L14 9V3M7.500 15h9',
  bell: 'M6 10a6 6 0 0 1 12 0c0 5 2 6 2 7H4c0-1 2-2 2-7zM10 20.5h4', common: 'M4 5h16M4 12h16M4 19h10', send: 'M21 4L3 11l6 2.5L17 7l-6 8 7 5z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
};
const icon = (name, size = 20) => `<svg class="icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${name === 'more' ? 3 : 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
const wordmark = (tag = 'a') => `<${tag} class="wordmark" ${tag === 'a' ? 'href="#/"' : ''}><img src="img/shield.webp" alt="" width="21" height="40"><span>Трекер</span></${tag}>`;
const inside = (s, from, to) => Math.max(0, Math.min(new Date(s.last), to) - Math.max(new Date(s.start), from));

// ---------- Состояние ----------
const load = async () => { const d = await call('overview'); if (d.scope === scope) data = d; }; // пока грузили, список могли переключить
let data = null, group = '', kills = null, found = null, shared = false;
const route = () => location.hash.replace(/^#\/?/, '').split('/');

const TABS = [['', 'Игроки', 'players'], ['squads', 'Команды', 'squads'], ['events', 'События', 'events'], ['servers', 'Серверы', 'servers'], ['kills', 'Кто меня убил', 'kills'], ['settings', 'Настройки', 'settings']];
const tabs = () => (data?.me.owner ? [...TABS, ['dev', 'Тест', 'dev']] : TABS);
// Полоса под шапкой: заголовок страницы, число и действия
const band = (title, { count = '', lead = '', side = '' } = {}) => `<div class="band"><div class="band-in"><div class="band-text"><h1>${title}${count === '' ? '' : ` <span class="gold">${count}</span>`}</h1>${lead ? `<div class="lead">${lead}</div>` : ''}</div>${side ? `<div class="links">${side}</div>` : ''}</div></div>`;
const scopes = () => switcher('scope', [['mine', `Мой${data.mine ? ` · ${data.mine}` : ''}`], ['all', `Общий${data.common ? ` · ${data.common}` : ''}`]], scope);
function shell(tab, top, html) {
  if (shared) {
    app.innerHTML = `<header class="top"><div class="top-in">${wordmark('span')}<span class="me dim">Отчёт об игроке</span></div></header>${top}<main>${html}</main>`;
    return;
  }
  const on = id => (tab === id ? 'aria-current="page"' : '');
  app.innerHTML = `<header class="top"><div class="top-in">${wordmark()}
    <nav class="tabs">${tabs().map(([id, text]) => `<a href="#/${id}" ${on(id)}>${text}</a>`).join('')}</nav>
    <div class="me"><span id="sync"></span><a class="button small home" href="${SPQR}">${icon('back', 18)}<span><span class="long">Вернуться на к</span><span class="short">К</span>лановый сайт</span></a><a class="button icon-btn bell ${data && heard(data.me) ? 'live' : ''}" href="#/alerts" ${on('alerts')} title="Уведомления" aria-label="Уведомления">${icon('bell', 22)}</a><button class="icon-btn" data-act="poll" title="Обновить" aria-label="Обновить">${icon('redo')}</button></div></div></header>
    ${top}<main>${html}</main>
    <div class="dock-wrap"><div class="dock-more" id="more" hidden>${tabs().slice(4).map(([id, text, i]) => `<a href="#/${id}" ${on(id)}>${icon(i, 22)}${text}</a>`).join('')}</div>
      <nav class="dock">${TABS.slice(0, 4).map(([id, text, i]) => `<a href="#/${id}" ${on(id)}>${icon(i, 22)}<span>${text}</span></a>`).join('')}<button data-act="more" class="${['kills', 'settings', 'dev'].includes(tab) ? 'on' : ''}">${icon('more', 22)}<span>Ещё</span></button></nav></div>`;
  syncText();
}
function syncText() {
  const el = document.getElementById('sync');
  if (!el || !data) return;
  const old = !data.lastPoll || Date.now() - new Date(data.lastPoll) > STALE;
  const text = data.problems[0] || (data.lastPoll ? `Проверено ${ago(data.lastPoll)}` : 'Проверок ещё не было');
  el.textContent = text; document.querySelector('[data-act=poll]').title = `Обновить. ${text}`;
  el.classList.toggle('warn', !!data.problems[0] || old);
}

// ---------- Вход ----------
function loginView() {
  document.title = 'Вход · Трекер Rust';
  app.innerHTML = `<div class="login"><img src="img/shield.webp" alt="" width="42" height="80"><h1>Трекер</h1>${loginNote ? `<p class="warn">${esc(loginNote)}</p>` : ''}${spqrButton('Войти через SPQR')}</div>`;
}
// Сайт SPQR живёт на том же адресе, поэтому его вход виден и здесь. Продлевает его библиотека самого сайта
let loginNote = '', tried = false, spqrDb;
const hasSpqr = () => !!store.get(SPQR_KEY);
const spqrButton = text => `<a class="button main" ${hasSpqr() ? 'href="#/" data-act="spqr"' : `href="${SPQR}#/me" target="_blank" data-act="spqr_open"`}><img src="img/shield.webp" alt="" width="12" height="23">${text}</a>`;
async function enterSpqr() {
  tried = true; loginNote = '';
  try {
    if (!spqrDb) {
      const lib = new Promise((ok, no) => document.head.append(Object.assign(document.createElement('script'), { src: `${SPQR}vendor/supabase.js`, onload: ok, onerror: no })));
      const [conf] = await Promise.all([import(`${SPQR}js/config.js`), lib]);
      spqrDb = window.supabase.createClient(conf.SUPABASE_URL, conf.SUPABASE_KEY, { auth: { flowType: 'pkce', autoRefreshToken: false, detectSessionInUrl: false } });
    }
  } catch { throw new Error('Сайт SPQR не отвечает'); }
  const jwt = (await spqrDb.auth.getSession()).data.session?.access_token;
  if (!jwt) throw new Error('Вход на сайте SPQR закончился. Войдите там ещё раз');
  setToken((await call('spqr', { jwt })).token);
  data = null;
}
// ---------- Игроки ----------
const findForm = (q = '') => `<form class="bar find" data-form="find"><input name="q" type="search" value="${esc(q)}" placeholder="Ник, SteamID или ссылка на профиль" aria-label="Ник, SteamID или ссылка на профиль" autocomplete="off" required><button class="main">Найти</button></form>`;

function playersView() {
  document.title = 'Трекер Rust';
  const groups = [...new Set(data.players.map(p => p.grp).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'));
  if (!groups.includes(group)) group = '';
  shell('', band('Игроки', { count: data.players.length, side: scopes() }), `<div class="split first">${findForm()}${groups.length ? `<select id="grp" aria-label="Команда"><option value="">Все команды</option>${groups.map(g => `<option ${g === group ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>` : ''}${scope === 'mine' && data.players.length ? `<button class="plain" data-act="share_list">${icon('common')}Поделиться списком</button>` : ''}</div>
    ${data.players.length ? '<div id="list"></div>' : `<div class="note"><p>${scope === 'mine' ? 'Вставьте ссылку на профиль Steam или SteamID, и трекер найдёт историю игрока. Ваш список видите только вы.' : 'Общий список видят и меняют все граждане SPQR. Пока он пуст.'}</p></div>`}`);
  listView();
}
function listView() {
  const box = document.getElementById('list');
  if (!box) return;
  const recent = Map.groupBy(data.recent, s => s.player_id);
  const rank = p => (p.state === 'rust' ? 0 : p.state === 'menu' ? 1 : 2);
  const list = data.players.map(p => ({ ...p, ses: recent.get(p.id) || [] })).filter(p => !group || p.grp === group)
    .sort((a, b) => rank(a) - rank(b) || new Date(b.last_rust || 0) - new Date(a.last_rust || 0) || a.nick.localeCompare(b.nick, 'ru'));
  playerRows(box, list);
}
function playerRows(box, list, extra = () => '') {
  const now = Date.now(), from = now - DAY;
  box.innerHTML = `<div class="list"><div class="axis"><span>Игрок</span><span>Сервер</span><span>За сутки</span><span class="right">7 дней</span></div>
  <ul class="rows">${list.map(p => {
    const bars = p.ses.filter(s => new Date(s.last) > from).map(s => ({ left: Math.max(0, (new Date(s.start) - from) / DAY * 100), wide: inside(s, from, now) / DAY * 100, s })), st = stateOf(p, p.here), sub = p.sub ?? p.grp;
    return `<li><a class="row" href="#/p/${p.steam_id}"><div class="person">${face(p)}<div class="cut"><div class="name cut">${esc(p.nick)}${p.alert ? icon('bell', 15) : ''}</div><div class="under">${sub ? `<span class="sub cut">${esc(sub)}</span>` : ''}${pillHtml(st)}</div></div></div>
      <div class="where cut">${whereHtml(st)}</div>
      <div class="day" role="img" aria-label="За сутки ${hours(bars.reduce((n, b) => n + inside(b.s, from, now), 0))}">${bars.map(b => `<i data-left="${b.left.toFixed(2)}" data-wide="${b.wide.toFixed(2)}" data-tip="${esc(`${time(b.s.start)}–${time(b.s.last)}\n${placeText(b.s)}`)}"></i>`).join('')}</div>
      <div class="right num">${hours(p.ses.reduce((n, s) => n + inside(s, now - 7 * DAY, now), 0))}</div></a>${extra(p)}</li>`;
  }).join('')}</ul></div>`;
  // стиль ставим из кода: политика безопасности страницы запрещает его в разметке
  for (const i of box.querySelectorAll('.day i')) { i.style.left = `${i.dataset.left}%`; i.style.width = `${i.dataset.wide}%`; }
}

// ---------- Поиск ----------
function searchView(q) {
  document.title = `${q} · Трекер Rust`;
  const row = p => `<li><a class="row hit" href="#/p/${p.id}">${face(p)}<div class="cut"><div class="name cut">${esc(p.nick)}</div>${p.aka ? `<div class="sub cut">также ${esc(p.aka)}</div>` : ''}</div>${stateHtml(stateOf({ ...p, checked: null }, { label: p.label }))}</a></li>`;
  const { mine, steam, problem } = found;
  shell('', band('Поиск'), `${findForm(q)}
    ${mine.length ? `<h2>Уже в трекере</h2><div class="list"><ul class="rows">${mine.map(row).join('')}</ul></div>` : ''}
    ${steam.length ? `<h2>Найдены в Steam</h2><div class="list"><ul class="rows">${steam.map(row).join('')}</ul></div>` : ''}
    ${problem ? `<br><p class="warn">${esc(problem)}</p>` : !mine.length && !steam.length ? '<p>Никого с таким ником не нашлось. Попробуйте вставить ссылку на профиль Steam.</p>' : ''}`);
}

// ---------- Страница игрока ----------
let current = null;
const n0 = v => Number(v).toLocaleString('ru', { maximumFractionDigits: 0 });
const n1 = v => Number(v).toLocaleString('ru', { maximumFractionDigits: v < 10 ? 2 : v < 100 ? 1 : 0 });
const table = rows => `<table class="facts"><tbody>${rows.map(([k, v]) => `<tr><td class="dim">${k}</td><td class="end">${v}</td></tr>`).join('')}</tbody></table>`;

function accountHtml(s) {
  const bans = [s.vac ? `VAC: ${s.vac}` : '', s.gameBans ? `игровых: ${s.gameBans}` : ''].filter(Boolean).join(', ');
  const year = /\d{4}/.exec(s.since)?.[0], facts = [];
  if (s.hours !== null) facts.push(['Часов в Rust', n0(s.hours)]);
  if (s.hours2w !== null) facts.push(['За 2 недели', `${n0(s.hours2w)} ч`]);
  facts.push(['Баны', bans ? `<span class="warn">${bans}${s.banDays !== null ? `, последний ${n0(s.banDays)} ${plural(s.banDays, 'день', 'дня', 'дней')} назад` : ''}</span>` : s.gameBans === null ? 'VAC нет' : 'нет']);
  if (s.firstRust) facts.push(['Первое достижение в Rust', date(s.firstRust)]);
  if (s.achievements) facts.push(['Достижений в Rust', n0(s.achievements)]);
  if (year) facts.push(['Аккаунт Steam', `с ${year} года`]);
  if (s.level !== null && s.level !== undefined) facts.push(['Уровень Steam', n0(s.level)]);
  if (s.friendsCount !== null && s.friendsCount !== undefined) facts.push(['Друзей в Steam', n0(s.friendsCount)]);
  return table(facts) + (s.hours === null ? `<p class="sub">${shared || data.hasKey ? Object.keys(s.stats || {}).length ? 'Часы в Rust игрок скрыл в Steam.' : 'Часы и статистику игрок скрыл в Steam.' : 'Часы и статистика появятся, когда вы добавите ключ Steam <a href="#/settings">в настройках</a>.'}</p>` : '');
}

// Как показатели распределены у 84 игроков Rust с открытой статистикой и 100+ часами (замер 30.12.2026): 2, 5, 10, 50, 90, 95 и 98 процентов
const POINTS = [2, 5, 10, 50, 90, 95, 98];
const USUAL = { kd: [0.351, 0.415, 0.448, 0.765, 1.553, 1.851, 2.04], hs: [0.106, 0.127, 0.142, 0.236, 0.376, 0.436, 0.477], acc: [0.128, 0.139, 0.178, 0.242, 0.322, 0.342, 0.345], kph: [0.122, 0.195, 0.336, 1.058, 2.24, 2.697, 3.115], dph: [0.149, 0.39, 0.495, 1.253, 2.41, 2.829, 3.354], rph: [0.335, 22.5, 53.5, 532, 1522, 1823, 2474], bph: [1.48, 2.77, 4.43, 19.8, 54.6, 80, 118.5] };
function place(k, v) {
  const q = USUAL[k];
  if (v <= q[0]) return 2;
  for (let i = 1; i < q.length; i++) if (v <= q[i]) return POINTS[i - 1] + (POINTS[i] - POINTS[i - 1]) * (v - q[i - 1]) / (q[i] - q[i - 1]);
  return 98;
}
function rates(s) {
  const x = s.stats || {}, h = s.hours, o = {};
  if (x.deaths >= 50) o.kd = (x.kill_player || 0) / x.deaths;
  if (x.bullet_hit_player >= 500) o.hs = (x.headshot || 0) / x.bullet_hit_player;
  if (x.bullet_fired >= 5000) o.acc = (x.bullet_hit_player || 0) / x.bullet_fired;
  if (h >= 100 && x.deaths) Object.assign(o, { kph: (x.kill_player || 0) / h, dph: x.deaths / h, rph: ((x.harvested_wood || 0) + (x.harvested_stones || 0)) / h, bph: (x.placed_blocks || 0) / h });
  return o;
}
function idle(s) {
  const r = rates(s);
  if (r.dph === undefined) return null;
  const low = [['kph', 'убийств'], ['dph', 'смертей'], ['rph', 'добычи'], ['bph', 'построек']].filter(([k]) => r[k] < USUAL[k][2]).map(x => x[1]);
  return { n: low.length, text: low.length >= 4 ? 'очень похоже' : low.length === 3 ? 'возможно' : low.length ? 'слабые признаки' : 'признаков нет', low };
}
function risk(r) {
  const s = r.steam, g = rates(s), why = [], add = (n, t) => why.push([n, t]), age = Date.parse(s.since) ? (Date.now() - Date.parse(s.since)) / DAY : null, lazy = idle(s);
  if (s.vac) add(40, `VAC-бан${s.vac > 1 ? ` ×${s.vac}` : ''}`);
  if (s.gameBans) add(40, `Бан в игре${s.gameBans > 1 ? ` ×${s.gameBans}` : ''}`);
  if (s.banDays !== null && s.banDays < 365) add(10, 'Бан меньше года назад');
  if (age !== null && age < 90) add(25, 'Новый аккаунт'); else if (age !== null && age < 365) add(15, 'Аккаунту меньше года');
  if (s.level !== null && s.level <= 2) add(5, `Уровень Steam ${s.level}`);
  if (s.hours && s.hours < 100 && g.kd > USUAL.kd[4]) add(15, 'Мало часов, но сильный');
  if (g.hs > USUAL.hs[6]) add(20, 'Слишком много хедшотов'); else if (g.hs > USUAL.hs[5]) add(10, 'Много хедшотов');
  if (g.acc > USUAL.acc[6]) add(10, 'Точность выше всех');
  if (g.kd > USUAL.kd[6]) add(10, 'K/D выше всех');
  if (g.kph > USUAL.kph[6]) add(10, 'Убивает чаще всех');
  if (lazy?.n >= 4) add(10, 'Похоже на накрутку часов');
  if (r.nicks.filter(n => Date.now() - new Date(n.first) < 30 * DAY).length >= 4) add(5, 'Часто меняет ник');
  const sum = why.reduce((n, w) => n + w[0], 0), blind = [!Object.keys(s.stats || {}).length, !s.hours, age === null].filter(Boolean).length;
  const [level, mark, tone] = sum >= 50 ? ['Высокий', '✕', 'bad'] : sum >= 25 ? ['Средний', '!', 'mid'] : blind >= 2 ? ['Мало данных', '?', 'none'] : ['Низкий', '✓', 'good'];
  return { level, mark, tone, why: why.sort((a, b) => b[0] - a[0]).map(w => w[1]) };
}

// Шкала: где игрок среди остальных. Середина — средний игрок
function skillHtml(s) {
  const g = rates(s), rows = [['kd', 'K/D', n1(g.kd)], ['acc', 'Точность', `${n0(g.acc * 100)}%`], ['hs', 'В голову', `${n0(g.hs * 100)}%`], ['kph', 'Убийств в час', n1(g.kph)], ['rph', 'Фарм в час', n0(g.rph)], ['bph', 'Стройка в час', n1(g.bph)]].filter(([k]) => g[k] !== undefined);
  if (!rows.length) return `<section class="card"><h2>Как играет</h2><div class="empty">${icon('lock', 24)}${Object.keys(s.stats || {}).length ? 'Пока мало данных' : shared || data.hasKey ? 'Статистика скрыта' : '<a href="#/settings">Добавьте ключ Steam</a>'}</div></section>`;
  return `<section class="card"><h2>Как играет</h2><div class="meters"><div class="meter head"><span></span><span class="ends"><i>слабее</i><i>средний</i><i>сильнее</i></span><span></span></div>${rows.map(([k, name, v]) => {
    const at = Math.round(place(k, g[k])), tone = at >= 75 ? 'strong' : at >= 35 ? 'even' : 'weak';
    return `<div class="meter" data-tip="${esc(`${name}: ${v}\nвыше, чем у ${at}% игроков`)}"><span>${name}</span><span class="scale ${tone}"><i data-wide="${at}"></i></span><b class="num">${v}</b></div>`;
  }).join('')}</div></section>`;
}

const STATS = {
  'Бой': { kill_player: 'Убийств игроков', deaths: 'Смертей', headshot: 'Попаданий в голову', bullet_fired: 'Выстрелов', bullet_hit_player: 'Пуль попало в игроков', arrow_fired: 'Стрел выпущено', arrow_hit_player: 'Стрел попало в игроков', shotgun_fired: 'Выстрелов из дробовика', shotgun_hit_player: 'Попаданий из дробовика', rocket_fired: 'Ракет выпущено', grenades_thrown: 'Гранат брошено', melee_strikes: 'Ударов ближнего боя', wounded: 'Раз сбит с ног' },
  'Добыча': { harvested_wood: 'Дерево', harvested_stones: 'Камень', 'acquired_metal.ore': 'Металлическая руда', acquired_scrap: 'Скрап', acquired_lowgradefuel: 'Топливо', harvested_cloth: 'Ткань', harvested_leather: 'Кожа', destroyed_barrels: 'Бочек разбито' },
  'Постройка и прочее': { placed_blocks: 'Блоков поставлено', upgraded_blocks: 'Блоков улучшено', blueprint_studied: 'Чертежей изучено', wires_connected: 'Проводов подключено', missions_completed: 'Заданий выполнено', horse_distance_ridden_km: 'Проехал на лошади, км', seconds_speaking: 'Говорил в микрофон' },
  'Животные и глупые смерти': { kill_scientist: 'Учёных убито', kill_bear: 'Медведей', kill_boar: 'Кабанов', kill_stag: 'Оленей', kill_wolf: 'Волков', kill_chicken: 'Куриц', death_suicide: 'Самоубийств', death_fall: 'Разбился', death_bear: 'Убит медведем', death_wolf: 'Убит волком' },
};
const statValue = (k, v) => (k === 'seconds_speaking' ? (v < 3600 ? span(v * 1000) : hours(v * 1000)) : n0(v));
function statsHtml(x) {
  const groups = Object.entries(STATS).map(([title, names]) => [title, Object.entries(names).filter(([k]) => x[k]).map(([k, t]) => [t, statValue(k, x[k])])]).filter(([, rows]) => rows.length);
  return groups.length ? `<div class="groups">${groups.map(([title, rows]) => `<div><h3>${title}</h3>${table(rows)}</div>`).join('')}</div>` : '';
}

function daysHtml(days) {
  const cols = [['kill_player', 'Убийств'], ['deaths', 'Смертей'], ['rocket_fired', 'Ракет'], ['harvested_wood', 'Дерево'], ['harvested_stones', 'Камень'], ['acquired_metal.ore', 'Металл'], ['placed_blocks', 'Построено']];
  const rows = days.map((d, i) => ({ ...d, prev: days[i + 1]?.day })).filter(d => Object.keys(d.grown).length);
  return `${rows.length ? `<div class="scroll"><table class="tight"><thead><tr><th>Период</th>${cols.map(c => `<th class="end">${c[1]}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, 14).map(d => `<tr><td class="num">${d.prev ? `${shortDate(`${d.prev}T12:00:00`)} – ` : ''}${shortDate(`${d.day}T12:00:00`)}</td>${cols.map(([k]) => `<td class="end num ${d.grown[k] ? '' : 'dim'}">${d.grown[k] ? n0(d.grown[k]) : '0'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : `<p class="dim">${days.length ? 'С прошлого просмотра ничего не изменилось.' : 'Статистика скрыта.'}</p>`}`;
}

// ---------- Закономерности ----------
const pad = h => `${String(h % 24).padStart(2, '0')}:00`;
function habits(r) {
  const now = Date.now(), from = Math.max(now - 28 * DAY, +new Date(r.player.since)), byDay = new Map(), byHour = Array(24).fill(0);
  for (const s of r.sessions) for (let t = Math.max(s.start, from); t < s.last;) {
    const d = new Date(t), next = Math.min(s.last, +new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1)), day = dayStart(t);
    byDay.set(day, (byDay.get(day) || 0) + next - t); byHour[d.getHours()] += next - t; t = next;
  }
  const top = Math.max(...byHour), at = byHour.indexOf(top), days = Math.max(1, Math.ceil((now - from) / DAY));
  // Привычное время: растём от самого частого часа, пока соседние часы хотя бы вполовину такие же
  let a = at, len = 1;
  while (len < 14) { const left = byHour[(a + 23) % 24], right = byHour[(a + len) % 24]; if (Math.max(left, right) < top * 0.5) break; if (left > right) a = (a + 23) % 24; len++; }
  let quiet = { len: 0, at: 0 };
  for (let h = 0; h < 24; h++) { let n = 0; while (n < 24 && byHour[(h + n) % 24] <= top * 0.08) n++; if (n > quiet.len) quiet = { len: n, at: h }; }
  const week = Array.from({ length: 7 }, () => [0, 0]);
  for (let i = 0; i < days; i++) { const d = nextDay(now, -i), w = week[(new Date(d).getDay() + 6) % 7]; w[0] += byDay.get(d) || 0; w[1]++; }
  return { played: byDay.size, days, byHour, top, best: { at: a, len }, quiet, week: week.map(([ms, n]) => (n ? ms / n : 0)) };
}
function habitsHtml(r) {
  const h = habits(r);
  if (h.played < 3) return `<section class="card"><h2>Когда играет</h2><div class="empty">${icon('events', 24)}${r.sessions.length ? 'Мало игр за месяц' : 'Сеансов пока нет'}</div></section>`;
  const peak = new Set(Array.from({ length: h.best.len }, (_, i) => (h.best.at + i) % 24)), now = new Date().getHours(), high = Math.max(...h.week), names = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  return `<section class="card"><h2>Когда играет</h2>
    <div class="answers"><div class="yes"><b>${pad(h.best.at)}–${pad(h.best.at + h.best.len)}</b><span>обычно в игре</span></div>${h.quiet.len >= 3 && h.quiet.len < 24 ? `<div><b>${pad(h.quiet.at)}–${pad(h.quiet.at + h.quiet.len)}</b><span>почти никогда</span></div>` : ''}</div>
    <div class="clock">${h.byHour.map((v, i) => `<div class="${peak.has(i) ? 'peak' : ''} ${i === now ? 'now' : ''}" data-tip="${pad(i)}–${pad(i + 1)}\n${n0(v / h.days / HOUR * 100)}% времени в игре"><i data-high="${(v / h.top * 100).toFixed(1)}"></i><span>${i % 3 ? '' : i}</span></div>`).join('')}</div>
    <div class="weekdays">${h.week.map((v, i) => `<div data-tip="${names[i]}: в среднем ${hours(v)}"><b>${v ? `${n1(Math.round(v / HOUR * 10) / 10)} ч` : '–'}</b><i data-high="${(v / (high || 1) * 100).toFixed(1)}"></i><span>${names[i]}</span></div>`).join('')}</div></section>`;
}

function teamHtml(r) {
  const s = r.steam, near = new Set((s?.friends || []).filter(f => f.near).map(f => f.id)), team = [...r.mates.map(m => ({ ...m, on: near.has(m.id) })), ...(s?.friends || []).filter(f => f.near && !r.mates.some(m => m.id === f.id)).map(f => ({ ...f, on: true }))].sort((a, b) => b.on - a.on);
  const rest = (s?.friends || []).filter(f => !f.near && !team.some(m => m.id === f.id));
  const chip = (f, sub) => `<a class="chip ${f.on ? 'live' : ''}" ${shared ? `href="https://steamcommunity.com/profiles/${f.id}" target="_blank" rel="noopener noreferrer"` : `href="#/p/${f.id}"`} data-tip="${esc(`${f.nick}\n${sub}`)}">${face(f)}<span class="cut">${esc(f.nick)}</span>${f.on ? '<span class="dot"></span>' : ''}</a>`;
  return `<section class="card"><h2>С кем играет</h2>${team.length ? `<div class="chips">${team.map(m => chip(m, m.on ? 'сейчас вместе на сервере' : `играли вместе ${ago(m.last)}`)).join('')}</div>` : `<div class="empty">${icon(s?.friendsOpen ? 'players' : 'lock', 24)}${!s || (!shared && !data.hasKey) ? 'Нужен ключ Steam' : s.friendsOpen ? 'Вместе ни с кем не замечен' : 'Друзья скрыты'}</div>`}
    ${rest.length ? `<h3>Друзья сейчас в Rust</h3><div class="chips">${rest.slice(0, 12).map(f => chip(f, f.label || 'сервер скрыт')).join('')}</div>` : ''}</section>`;
}
const nicksHtml = (list, nick) => `<section class="card"><h2>Ники</h2><div class="nicks">${list.slice(0, 12).map(n => `<span class="${n.nick === nick ? 'now' : ''}" data-tip="${esc(n.nick === nick ? 'сейчас' : n.first ? `с ${date(n.first)}` : '')}">${esc(n.nick)}</span>`).join('')}</div>${list.length > 12 ? `<details><summary>Ещё ${list.length - 12}</summary><div class="nicks">${list.slice(12).map(n => `<span>${esc(n.nick)}</span>`).join('')}</div></details>` : ''}</section>`;

// ---------- Графики сеансов ----------
const unpack = r => r.sessions.map(([i, a, b, who], n) => ({ id: n, who: who && String(who), ...r.places[i], start: a * 1000, last: b * 1000 }));
const dayStart = t => { const d = new Date(t); return +new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
const nextDay = (t, n = 1) => { const d = new Date(t); return +new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); };
const shortDate = t => new Date(t).toLocaleDateString('ru', { day: 'numeric', month: 'short' }).replace('.', '');
const weekDay = t => new Date(t).toLocaleDateString('ru', { weekday: 'short' });
// Сеансы на разных серверах иногда накладываются: общее время считаем без повторов
function union(list, from, to) {
  let sum = 0, end = 0;
  for (const s of [...list].sort((a, b) => a.start - b.start)) { const a = Math.max(s.start, from, end), b = Math.min(s.last, to); if (b > a) { sum += b - a; end = b; } }
  return sum;
}
const sum = (list, from, to) => list.reduce((n, s) => n + inside(s, from, to), 0);
const when = s => `${date(s.start)}, ${time(s.start)}–${time(s.last)}`;

// Одна строка: подпись, лента времени с сеансами, итог. Подписи и отметки времени общие
function lanes(rows, from, to, ticks, head) {
  const at = t => (t - from) / (to - from) * 100, tiny = (to - from) / 700;
  const grid = ticks.map(k => `<u data-left="${at(k.t).toFixed(3)}"></u>`).join('');
  return `<div class="lanes"><div class="lane top"><span>${head[0]}</span><span class="ticks">${ticks.map(k => `<span data-left="${at(k.t).toFixed(3)}">${k.text}</span>`).join('')}</span><span class="right">${head[1]}</span></div>
    ${rows.map(row => {
      const bars = [];
      for (const s of row.list.filter(s => s.last > from && s.start < to).sort((a, b) => a.start - b.start)) {
        const a = Math.max(s.start, from), b = Math.min(s.last, to), prev = bars.at(-1);
        // на длинном периоде соседние сеансы сливаются в точку: рисуем их одной полосой
        if (prev && a - prev.b < tiny && prev.dim === !!s.dim && prev.s.paint === s.paint) { prev.b = Math.max(prev.b, b); prev.n++; prev.ms += b - a; prev.last = s; } else bars.push({ a, b, n: 1, ms: b - a, s, last: s, dim: !!s.dim });
      }
      const real = s => s.real || s; // на графике по дням сеансы сдвинуты к общим суткам, в подсказке нужны настоящие
      const tip = b => (b.n === 1 ? `${when(real(b.s))}\n${span(real(b.s).last - real(b.s).start)}${row.tip ? `\n${row.tip(b.s)}` : ''}` : `${date(real(b.s).start)}${date(real(b.last).last) === date(real(b.s).start) ? '' : ` – ${date(real(b.last).last)}`}\n${b.n} ${plural(b.n, 'сеанс', 'сеанса', 'сеансов')}, ${span(b.ms)}`);
      const tag = row.key === undefined ? 'div' : 'button';
      return `<${tag} class="lane ${row.on ? 'on' : ''}" ${row.key === undefined ? '' : `type="button" data-act="lane" data-key="${row.key}" aria-pressed="${!!row.on}"`}><span class="cut ${row.quiet ? 'dim' : ''}" ${row.key === undefined ? '' : `title="${row.key}"`}>${row.name}</span><span class="track">${grid}${bars.map(b => `<i class="${b.dim ? 'faint' : ''}" data-left="${at(b.a).toFixed(3)}" data-wide="${((b.b - b.a) / (to - from) * 100).toFixed(3)}" ${b.s.paint ? `data-paint="${b.s.paint}"` : ''} data-tip="${esc(tip(b))}"></i>`).join('')}</span><span class="right num ${row.quiet ? 'dim' : ''}">${row.end}</span></${tag}>`;
    }).join('')}</div>`;
}
// стиль ставим из кода: политика безопасности страницы запрещает его в разметке
function setPlaces(box) {
  for (const e of box.querySelectorAll('[data-left]')) e.style.left = `${e.dataset.left}%`;
  for (const e of box.querySelectorAll('[data-wide]')) e.style.width = `${e.dataset.wide}%`;
  for (const e of box.querySelectorAll('[data-high]')) e.style.height = `${e.dataset.high}%`;
  for (const e of box.querySelectorAll('[data-paint]')) e.style.background = e.dataset.paint;
}
function dateTicks(from, to) {
  const days = (to - from) / DAY, room = innerWidth < 700 ? 4 : 8, out = [];
  if (days > 200) {
    const step = [1, 2, 3, 6, 12].find(m => days / 30.4 / m <= room) || 12, d = new Date(from);
    for (let t = new Date(d.getFullYear(), Math.ceil((d.getMonth() + 1) / step) * step, 1); +t < to; t = new Date(t.getFullYear(), t.getMonth() + step, 1)) out.push({ t: +t, text: t.toLocaleDateString('ru', { month: 'short', year: '2-digit' }).replace(/\.| г/g, '') });
  } else {
    const step = [1, 2, 3, 5, 7, 14, 28].find(n => days / n <= room) || 28;
    for (let t = dayStart(from); t < to; t = nextDay(t, step)) out.push({ t, text: shortDate(t) });
  }
  return out.filter(k => (k.t - from) / (to - from) < 0.96);
}
// Цвет закреплён за сервером, пока открыта страница: при смене периода он не перекрашивается
const COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#9085e9'], OTHER = '#6b7180';
let paints = new Map();
function paintFor(names) {
  for (const n of [...paints.keys()]) if (!names.includes(n)) paints.delete(n);
  for (const n of names) if (!paints.has(n)) paints.set(n, COLORS.find(c => ![...paints.values()].includes(c)));
}
const PERIODS = [[7, '7 дней'], [30, '30 дней'], [90, '90 дней'], [0, 'Всё время']];
const switcher = (act, list, now) => `<div class="switch" role="group">${list.map(([v, t]) => `<button type="button" data-act="${act}" data-v="${v}" aria-pressed="${v === now}">${t}</button>`).join('')}</div>`;
let look = { days: 30, all: false, only: null };

function chartsView() {
  const box = document.getElementById('charts');
  if (!box) return;
  const all = current.sessions, now = Date.now(), first = all.reduce((a, s) => Math.min(a, s.start), now), key = s => s.label || placeText(s);
  const from = look.days ? nextDay(now, 1 - look.days) : dayStart(first), list = all.filter(s => s.last > from), total = Math.round((dayStart(now) - from) / DAY) + 1;
  const byDay = new Map();
  for (const s of list) for (let d = Math.max(dayStart(s.start), from); d < s.last; d = nextDay(d)) byDay.has(d) ? byDay.get(d).push(s) : byDay.set(d, [s]);
  const servers = [...Map.groupBy(list, key)].map(([name, l]) => ({ name, l, ms: sum(l, from, now) })).sort((a, b) => b.ms - a.ms), top = servers.slice(0, 6), rest = servers.slice(6);
  paintFor(top.map(x => x.name));
  if (!servers.some(x => x.name === look.only)) look.only = null;
  const dress = s => ({ ...s, paint: paints.get(key(s)) || OTHER, dim: !!look.only && key(s) !== look.only });
  const most = servers[0]?.ms || 1, line = x => `<button type="button" class="srv ${x.name === look.only ? 'on' : ''}" data-act="lane" data-key="${esc(x.name)}" aria-pressed="${x.name === look.only}" title="${esc(x.name)}"><i class="key" data-paint="${paints.get(x.name) || OTHER}"></i><span class="cut">${esc(x.name)}</span><b class="num">${hours(x.ms)}</b><span class="fill"><i data-wide="${(x.ms / most * 100).toFixed(1)}" data-paint="${paints.get(x.name) || OTHER}"></i></span></button>`;
  let html = `<div class="split first"><h2>Где и когда играл</h2>${switcher('period', PERIODS, look.days)}</div>`;
  if (!list.length) html += `<div class="empty">${icon('events', 24)}Не играл. Последний раз ${ago(all[0].last)}</div>`;
  else {
    let chart;
    if (look.days && look.days <= 30) {
      const rows = Array.from({ length: look.days }, (_, i) => nextDay(now, -i)).filter(d => d >= dayStart(first)), clock = innerWidth >= 700 ? [0, 3, 6, 9, 12, 15, 18, 21] : [0, 6, 12, 18];
      const base = +new Date(2024, 0, 1), shift = (s, d) => ({ ...dress(s), real: s, start: base + Math.max(s.start, d) - d, last: base + Math.min(s.last, nextDay(d)) - d });
      chart = lanes(rows.map(d => { const l = byDay.get(d) || []; return { quiet: !l.length, name: `${shortDate(d)} <span class="wd ${[0, 6].includes(new Date(d).getDay()) ? 'off' : ''}">${weekDay(d)}</span>`, end: l.length ? hours(union(l, d, nextDay(d))) : '–', tip: key, list: l.map(x => shift(x, d)) }; }), base, base + DAY, clock.map(h => ({ t: base + h * HOUR, text: h })), ['', '']).replace('class="lanes"', 'class="lanes tight"');
    } else {
      const week = look.days ? 7 : Math.max(7, Math.ceil(total / 52 / 7) * 7), cols = [], names = [...top.map(x => x.name), null];
      for (let a = from; a < now; a = nextDay(a, week)) { const b = nextDay(a, week), parts = names.map(n => ({ n, ms: sum(n === null ? rest.flatMap(x => x.l) : top.find(x => x.name === n).l, a, b) })).filter(x => x.ms); cols.push({ a, b: Math.min(now, b), parts, ms: parts.reduce((n, x) => n + x.ms, 0) }); }
      const high = Math.max(...cols.map(c => c.ms), 1), marks = Math.ceil(cols.length / (innerWidth < 700 ? 4 : 7));
      chart = `<div class="stack-chart">${cols.map((c, i) => `<div data-tip="${esc(`${shortDate(c.a)} – ${shortDate(c.b - 1)}\n${c.ms ? [hours(c.ms), ...c.parts.map(x => `${x.n ?? 'Другие'}: ${hours(x.ms)}`)].join('\n') : 'не играл'}`)}"><div class="pile" data-high="${(c.ms / high * 100).toFixed(1)}">${c.ms === high ? `<b>${hours(high)}</b>` : ''}${c.parts.map(x => `<i class="${look.only && x.n !== look.only ? 'faint' : ''}" data-high="${(x.ms / c.ms * 100).toFixed(1)}" data-paint="${paints.get(x.n) || OTHER}"></i>`).join('')}</div><span>${i % marks ? '' : shortDate(c.a)}</span></div>`).join('')}</div>`;
    }
    const others = rest.reduce((n, x) => n + x.ms, 0);
    html += `<div class="played"><div class="side"><div class="sums"><div><b>${hours(union(list, from, now))}</b><span>в игре</span></div><div><b>${byDay.size}</b><span>${plural(byDay.size, 'день', 'дня', 'дней')} играл</span></div><div class="dim"><b>${total - byDay.size}</b><span>${plural(total - byDay.size, 'день', 'дня', 'дней')} не играл</span></div></div>
      <div class="srvs">${top.map(line).join('')}${rest.length ? look.all ? `${rest.map(line).join('')}<button class="plain small" data-act="all_servers">Свернуть</button>` : `<button type="button" class="srv" data-act="all_servers"><i class="key" data-paint="${OTHER}"></i><span class="cut">Ещё ${rest.length} ${plural(rest.length, 'сервер', 'сервера', 'серверов')}</span><b class="num">${hours(others)}</b><span class="fill"><i data-wide="${Math.min(100, others / most * 100).toFixed(1)}" data-paint="${OTHER}"></i></span></button>` : ''}</div></div>
      <div class="plot">${chart}</div></div>`;
  }
  box.innerHTML = html;
  setPlaces(box);
}

const HOW = { nicks: 'автоматически: в Steam и на серверах совпала история смены ников', nick: 'автоматически: совпали ник, сервер и время входа', time: 'автоматически: три раза совпало время входа и выхода, но ник другой', hand: 'вами' };
const linkHtml = p => `<p>Аккаунт на серверах привязан ${HOW[p.person_how] || ''}.</p><button class="plain" data-act="unlink">Это другой человек, отвязать</button>`;
// Трекер не уверен, кто это на серверах: выбирает человек
const pickHtml = () => `<section class="card pick"><h2>Какой из них он?</h2><p class="dim">Выберите аккаунт, и вся его история появится здесь.</p>
  <div id="guesses"><p class="dim">Ищу похожих…</p></div>
  <form class="bar" data-form="link"><label class="grow">Или ссылка на его BattleMetrics<input name="person" placeholder="https://www.battlemetrics.com/players/…" autocomplete="off" required></label><button>Привязать</button></form></section>`;
function guessesView(list) {
  const box = document.getElementById('guesses');
  if (!box) return;
  const mine = current.steam?.hours2w ? Math.round(current.steam.hours2w) : null;
  // Steam сам видел его в Rust. Кто с тех пор на серверы не заходил, тот вряд ли он
  const steamSaw = Math.max(0, ...current.sessions.filter(s => s.place !== 'hours').map(s => s.start)), late = g => !g.now && steamSaw && new Date(g.last) < steamSaw - HOUR;
  list = [...list.filter(g => !late(g)), ...list.filter(late)];
  const why = g => [g.old && 'в Steam раньше был такой ник', g.nicks > 1 && `ники менялись в те же дни: ${g.nicks}`, g.nicks === 1 && g.ok >= 5 && g.ok >= g.seen * 0.6 && 'ник совпадает давно', `за 2 недели ${g.hours2w} ч`].filter(Boolean).join(', ');
  box.innerHTML = `${list.length ? `${list.every(late) ? `<p class="warn">Похоже, его здесь нет: Steam видел его в игре ${date(steamSaw)}, позже всех. Лучше вставьте ссылку.</p>` : ''}${mine ? `<p class="sub">В Steam у него ${mine} ч за 2 недели</p>` : ''}
    <ul class="rows">${list.map(g => `<li><div class="row guess"><div class="cut"><div class="name cut">${esc(g.nick)}</div><div class="sub">${g.now ? '<span class="on">сейчас в игре</span>' : `был ${ago(g.last)}`}, ${why(g)}${late(g) ? '. <span class="warn">Вряд ли он</span>' : ''}</div>${g.also.length ? `<div class="sub">Другие ники: ${esc(g.also.join(', '))}</div>` : ''}<div class="sub">${esc(g.servers.join(' · '))}</div></div><div class="links"><a class="button plain" href="https://www.battlemetrics.com/players/${g.id}" target="_blank" rel="noopener noreferrer">Проверить</a><button data-act="link" data-id="${g.id}">Это он</button></div></div></li>`).join('')}</ul>`
    : '<p>Аккаунтов с такими никами на серверах не нашлось.</p>'}<button class="plain small" data-act="guess_again">Искать заново</button>`;
}
async function loadGuesses(again = false) {
  const id = current.player.id, hash = location.hash;
  try {
    const r = await call('guesses', { id, again });
    if (location.hash !== hash) return;
    if (r.linked) { await load(); await render(); toast('Нашёл сам: история загружена'); } else guessesView(r.list);
  } catch (e) { const box = document.getElementById('guesses'); if (box && location.hash === hash) box.innerHTML = `<p class="warn">${esc(e.message)}</p>`; }
}

function playerView(r) {
  r.sessions = unpack(r);
  current = Object.assign(r, { here: ['rust', 'menu'].includes(r.player?.state) && r.player.here });
  if (r.steam && !r.steam.hours) r.steam.hours = r.steam.hours2w = null; // скрытые часы Steam отдаёт нулём
  if (r.player) { const where = scope === 'all' ? r.player.common ? 'all' : 'mine' : r.player.mine ? 'mine' : 'all'; Object.assign(r.player, { where }, where === 'all' ? r.player.common : r.player.mine); } // из какого списка заметка и команда
  const p = r.player, s = r.steam, id = p?.steam_id || s.id, nick = p?.nick || s.nick;
  document.title = `${nick} · Трекер Rust`;
  const open = p && r.here && r.sessions.find(x => Math.abs(x.start - new Date(p.here.start)) < 1000);
  const st = p ? stateOf({ ...p, last_rust: r.sessions[0]?.last }, p.here) : stateOf({ state: s.presence === 'Main menu' && s.state === 'rust' ? 'menu' : s.state, presence: s.presence, title: s.title }, { label: s.label });
  const g = s ? rates(s) : {}, danger = s && risk(r), nicks = r.nicks.length ? r.nicks : [{ nick }], blocked = '<b class="dim">скрыто</b>';
  const tile = (big, text, cls = '') => `<div class="tile ${cls}">${big}<span>${text}</span></div>`, more = (title, html) => (html ? `<details class="card more"><summary>${title}${icon('down')}</summary>${html}</details>` : '');
  const act = (tag, attrs, name, text) => `<${tag} class="act" ${attrs}><i>${icon(name, 18)}</i>${text}</${tag}>`;
  const press = (on, attrs, name, text) => act('button', `${attrs} aria-pressed="${!!on}"`, name, text);
  shell('', `<div class="band person-band"><div class="band-in">${face({ avatar: s?.avatar || p?.avatar })}<div class="band-text"><h1>${esc(nick)}</h1>${stateHtml(st)}</div>
      <div class="links">${shared ? '' : `${p ? press(p.mine, 'data-act="join" data-list="mine"', 'players', 'Мой список') : '<button class="main" data-act="join" data-list="mine">Следить</button>'}${press(p?.common, 'data-act="join" data-list="all"', 'common', 'Общий список')}${p ? press(p.alert, 'data-act="alert"', 'bell', 'Уведомлять') : ''}`}${act('a', `href="https://steamcommunity.com/profiles/${id}" target="_blank" rel="noopener noreferrer"`, 'ext', 'Steam')}${shared ? '' : `${act('button', 'data-act="share"', 'copy', 'Поделиться')}${p?.grp && p.where === scope ? act('a', `href="#/squad/${encodeURIComponent(p.grp)}"`, 'squads', esc(p.grp)) : ''}`}</div></div></div>`, `
    ${r.problem ? `<p class="warn">${esc(r.problem)}</p>` : ''}
    ${s ? `<div class="tiles">${tile(s.hours === null ? blocked : `<b>${n0(s.hours)}</b>`, 'часов в Rust')}${tile(s.hours2w === null ? p && r.sessions.length ? `<b>${n0(union(r.sessions, Date.now() - 14 * DAY, Date.now()) / HOUR)}</b>` : blocked : `<b>${n0(s.hours2w)}</b>`, 'часов за 2 недели')}${tile(g.kd === undefined ? blocked : `<b>${n1(g.kd)}</b>`, 'K/D')}${tile(`<b><i class="mark">${danger.mark}</i>${danger.level}</b>`, 'риск', `risk ${danger.tone}`)}</div>
      ${danger.why.length ? `<div class="flags">${danger.why.map(w => `<span class="${danger.tone}">${esc(w)}</span>`).join('')}</div>` : ''}` : ''}
    ${p && !p.person && !shared && r.live ? pickHtml() : ''}
    <div class="pair">${p && (p.person || r.sessions.length) ? habitsHtml(r) : ''}${s ? skillHtml(s) : ''}</div>
    ${p && r.sessions.length ? '<section id="charts" class="card"></section>' : ''}
    <div class="pair">${teamHtml(r)}${nicksHtml(nicks, nick)}</div>
    ${p && !shared ? more(p.where === 'all' ? 'Общая заметка и команда' : 'Моя заметка и команда', `<form class="stack" data-form="save">
        <label>Команда<input name="grp" value="${esc(p.grp)}" maxlength="40" autocomplete="off"></label>
        <label>Заметка<textarea name="note" maxlength="2000">${esc(p.note)}</textarea></label>
        <div><button class="main">Сохранить</button></div></form>${p.person ? `<br>${linkHtml(p)}` : ''}`).replace('<details class="card more">', p.note ? '<details class="card more" open>' : '<details class="card more">') : ''}
    ${s ? more('Вся статистика Rust', statsHtml(s.stats || {})) : ''}
    ${p && r.days.some(d => Object.keys(d.grown).length) ? more('Прогресс', daysHtml(r.days)) : ''}
    ${p && r.sessions.length ? more('Все сеансы', sessionsHtml(r.sessions, open?.id)) : ''}
    ${s ? more('Аккаунт Steam', `${accountHtml(s)}<p class="sub">Баны на российских проектах: <a href="https://rustbans.ru/" target="_blank" rel="noopener noreferrer">rustbans.ru</a>, SteamID ${esc(s.id)}</p>`) : ''}`);
  setPlaces(app);
  paints = new Map();
  if (document.getElementById('guesses')) loadGuesses();
  look = { days: look.days, all: false, only: null };
  chartsView();
}
function sessionsHtml(list, openId) {
  const shown = list.slice(0, 60);
  return `<div class="scroll"><table class="tight"><thead><tr><th>День</th><th>Время</th><th>Длительность</th><th>Сервер</th></tr></thead><tbody>${shown.map((s, i) => {
    const d = date(s.start), open = s.id === openId, next = !open && date(s.last) !== d;
    return `<tr><td class="num">${i && date(shown[i - 1].start) === d ? '' : d}</td><td class="num">${time(s.start)}–${open ? 'сейчас' : time(s.last) + (next ? ` <span class="dim">${date(s.last)}</span>` : '')}</td><td class="num">${span(new Date(s.last) - new Date(s.start))}</td><td class="${s.label ? '' : 'dim'}">${esc(placeText(s))}</td></tr>`;
  }).join('')}</tbody></table></div>${list.length > shown.length ? `<p class="sub">Показаны последние ${shown.length} из ${list.length}.</p>` : ''}`;
}

// ---------- Команды ----------
// on: на сервере; near: в Rust, но ещё не на сервере (меню, очередь); off: остальные
const tone = p => (p.checked && Date.now() - new Date(p.checked) > STALE ? 'off' : p.state === 'rust' && p.here ? 'on' : ['rust', 'menu'].includes(p.state) ? 'near' : 'off');
const upIn = l => l.filter(p => tone(p) === 'on').length;
const teamForm = (name = '') => {
  const free = data.players.filter(p => !name || p.grp !== name).sort((a, b) => a.nick.localeCompare(b.nick, 'ru'));
  return `<form class="stack" data-form="follow_many">
  ${name ? `<input type="hidden" name="grp" value="${esc(name)}">` : '<label>Название<input name="grp" maxlength="40" placeholder="например, база на G12" autocomplete="off" required></label>'}
  ${free.length ? `<div><div class="label">Из списка</div><div class="chips">${free.map(p => `<label class="chip pickchip"><input type="checkbox" name="pick" value="${p.steam_id}">${face(p)}<span class="cut">${esc(p.nick)}${p.grp ? ` <span class="was">${esc(p.grp)}</span>` : ''}</span></label>`).join('')}</div></div>` : ''}
  <label>Новые: ссылки на Steam или SteamID, каждый с новой строки<textarea name="list"></textarea></label>
  <div><button class="main">${name ? 'Добавить' : 'Создать команду'}</button></div></form>`;
};
const teamsHtml = () => [...Map.groupBy(data.players.filter(p => p.grp), p => p.grp)].map(([name, l]) => ({ name, l, on: upIn(l) })).sort((a, b) => b.on - a.on || a.name.localeCompare(b.name, 'ru')).map(({ name, l, on }) => {
  const order = { on: 0, near: 1, off: 2 }, where = [...Map.groupBy(l.filter(p => tone(p) === 'on'), p => p.here.label || 'сервер скрыт')].map(([k, x]) => `${k}${x.length > 1 ? `: ${x.length}` : ''}`).join(' · ');
  return `<a class="card team ${on ? 'up' : ''}" href="#/squad/${encodeURIComponent(name)}"><div class="team-top"><h2 class="cut">${esc(name)}</h2>${data.watched.includes(name) ? icon('bell', 20) : ''}</div>
    <div class="score"><b>${on}</b><span>из ${l.length} на сервере</span></div>
    <div class="faces">${[...l].sort((a, b) => order[tone(a)] - order[tone(b)]).map(p => `<span class="${tone(p)}" title="${esc(p.nick)}">${face(p)}</span>`).join('')}</div>
    <div class="sub cut">${esc(where) || 'Никого на сервере'}</div></a>`;
}).join('');
function squadsView() {
  document.title = 'Команды · Трекер Rust';
  const n = new Set(data.players.map(p => p.grp).filter(Boolean)).size;
  shell('squads', band('Команды', { count: n || '', side: scopes() }), `<div id="teams" class="teams">${teamsHtml()}</div><section class="card narrow"><h2>Новая команда</h2>${teamForm()}</section>`);
}

// В какие часы в игре хоть кто-то из команды. Считаем по дням, когда записывались уже все
function raidWindow(members, sessions) {
  const now = Date.now(), made = members.map(m => +new Date(m.since)), HOURS = 24;
  let from = Math.max(now - 28 * DAY, ...made), weak = false;
  if (now - from < 3 * DAY) { from = Math.max(now - 28 * DAY, Math.min(...made)); weak = true; }
  if (now - from < 3 * DAY) return { left: Math.ceil((3 * DAY - (now - from)) / HOUR) };
  const seen = Array(HOURS).fill(0), busy = Array(HOURS).fill(0), start = new Date(from);
  for (let t = +new Date(start.getFullYear(), start.getMonth(), start.getDate(), start.getHours() + 1); t + HOUR <= now; t += HOUR) {
    const h = new Date(t).getHours();
    seen[h]++;
    if (sessions.some(s => inside(s, t, t + HOUR) >= 10 * 60_000)) busy[h]++;
  }
  const share = busy.map((b, h) => (seen[h] ? b / seen[h] : 0));
  const run = max => { let best = { len: 0, at: 0 }; for (let h = 0; h < HOURS; h++) { let len = 0; while (len < HOURS && share[(h + len) % HOURS] <= max) len++; if (len > best.len) best = { at: h, len }; } return best; };
  let win = run(0.1);
  if (win.len < 2) win = run(0.25);
  const good = win.len >= 2;
  if (!good) { const sum = h => share[h] + share[(h + 1) % HOURS] + share[(h + 2) % HOURS]; win = { at: [...share.keys()].reduce((a, h) => (sum(h) < sum(a) ? h : a), 0), len: 3 }; }
  const mean = Array.from({ length: win.len }, (_, i) => share[(win.at + i) % HOURS]).reduce((a, b) => a + b, 0) / win.len;
  return { share, win, good, mean, weak, days: Math.floor((now - from) / DAY) };
}

let squad = null;
const teamBand = r => { const on = upIn(r.members); return band(esc(r.name), { count: `${on} из ${r.members.length}`, lead: pillHtml(on ? { kind: 'rust', pill: 'На сервере' } : { kind: 'off', pill: 'Никого на сервере' }), side: `<button class="act" data-act="watch_team" aria-pressed="${r.watched}"><i>${icon('bell', 18)}</i>Следить за командой</button>` }); };
function mateHtml(m) {
  const t = tone(m), st = stateOf(m, m.here), line = t === 'on' ? [m.here.label || 'Сервер скрыт', span(Math.max(0, Date.now() - new Date(m.here.start)))] : t === 'near' ? [m.state === 'rust' ? 'В Rust, сервер не виден' : st.pill, ''] : [m.state === 'other' ? st.text : st.pill, m.state === 'other' ? st.sub : st.text];
  return `<a class="mate ${t}" href="#/p/${m.steam_id}">${face(m)}<span class="cut"><b class="cut">${esc(m.nick)}</b><span class="cut">${esc(line[0])}</span>${line[1] ? `<span class="cut">${esc(line[1])}</span>` : ''}</span></a>`;
}
const rosterHtml = r => [['on', 'На сервере'], ['near', 'В Rust, но не на сервере'], ['off', 'Не играют в Rust']].map(([t, title]) => {
  const l = r.members.filter(m => tone(m) === t).sort((a, b) => (a.here?.label || '').localeCompare(b.here?.label || '') || new Date(b.last_rust || 0) - new Date(a.last_rust || 0));
  return l.length ? `<h3 class="roster-head ${t}">${title} <b>${l.length}</b></h3><div class="roster">${l.map(mateHtml).join('')}</div>` : '';
}).join('');
function squadView(r) {
  squad = r;
  document.title = `${r.name} · Трекер Rust`;
  const by = Map.groupBy(r.sessions, s => s.player_id), blind = r.members.filter(m => m.state === 'hidden' && !by.has(m.id)), w = raidWindow(r.members, r.sessions);
  let raid;
  if (w.left) raid = `<p class="dim">Нужно хотя бы 3 дня записи. Осталось примерно ${w.left > 48 ? `${Math.ceil(w.left / 24)} дня` : `${w.left} ч`}.</p>`;
  else {
    const all = w.win.len === 24, text = all ? 'Команда почти не играет' : `${pad(w.win.at)}–${pad(w.win.at + w.win.len)}`;
    raid = `<p class="big">${text}</p><p class="dim">${all ? 'За месяц почти никто не заходил' : `${w.good ? 'обычно никого нет' : 'самые спокойные часы'}, кто-то в игре в ${n0(w.mean * 100)}% случаев`}</p>
      <div class="hours" id="hours" role="img" aria-label="Как часто в игре хоть кто-то, по часам"></div>${w.weak ? '<p class="sub">Часть игроков добавлена недавно, окно может быть короче.</p>' : ''}`;
  }
  const more = (title, html) => `<details class="card more"><summary>${title}${icon('down')}</summary>${html}</details>`;
  shell('squads', teamBand(r), `<div id="roster">${rosterHtml(r)}</div>
    <section class="card raid"><h2>Когда рейдить</h2>${raid}</section>
    ${blind.length ? `<div class="note"><p>Не вижу, когда играют: ${blind.map(m => `<a href="#/p/${m.steam_id}">${esc(m.nick)}</a>`).join(', ')}. Профили закрыты, и в окне для рейда они не учтены.</p></div>` : ''}
    <h2>Кто сколько играет</h2><div id="members" class="members"></div>
    ${more('Добавить игроков', teamForm(r.name))}
    ${more('Переименовать или распустить', `<form class="bar" data-form="rename_team"><label class="grow">Название<input name="to" value="${esc(r.name)}" maxlength="40" autocomplete="off" required></label><button class="main">Сохранить</button><button type="button" class="plain" data-act="drop_team">Распустить команду</button></form>`)}`);
  const rank = { on: 0, near: 1, off: 2 };
  playerRows(document.getElementById('members'), r.members.map(m => ({ ...m, sub: '', ses: by.get(m.id) || [] })).sort((a, b) => rank[tone(a)] - rank[tone(b)] || new Date(b.last_rust || 0) - new Date(a.last_rust || 0)),
    p => `<button class="plain small" data-act="leave_squad" data-id="${p.id}">Убрать</button>`);
  const box = document.getElementById('hours');
  if (box) {
    const quiet = new Set(Array.from({ length: w.win.len }, (_, i) => (w.win.at + i) % 24)), h0 = new Date().getHours();
    box.innerHTML = w.share.map((v, h) => `<div class="${quiet.has(h) ? 'quiet' : ''} ${h === h0 ? 'now' : ''}" data-tip="${pad(h)}–${pad(h + 1)}
кто-то в игре в ${n0(v * 100)}% случаев"><i data-v="${v}"></i><span>${h % 3 ? '' : h}</span></div>`).join('');
    for (const b of box.querySelectorAll('i')) b.style.height = `${Math.max(2, b.dataset.v * 106)}px`;
  }
}

// ---------- События ----------
function eventsView(list) {
  document.title = 'События · Трекер Rust';
  const say = e => ({ launch: 'запустил Rust', queue: 'встал в очередь на сервер', join: e.text ? `зашёл на сервер: ${esc(e.text)}` : 'зашёл в Rust, сервер скрыт', leave: e.text ? `вышел с сервера: ${esc(e.text)}` : 'вышел из Rust', move: `теперь на сервере ${esc(e.text)}`, nick: `сменил ник, раньше был ${esc(e.was)}`, ban: `<span class="warn">получил бан: было ${esc(e.was)}, стало ${esc(e.text)}</span>` })[e.kind];
  shell('events', band('События', { side: scopes() }), `${list.length ? `<div class="list"><ul class="rows">${list.map((e, i) => `<li><a class="row event" href="#/p/${e.steam_id}">${face(e)}<div class="cut"><div class="name cut">${esc(e.nick)}</div><div class="sub">${say(e)}</div></div><span class="num dim">${i && date(list[i - 1].at) === date(e.at) ? '' : `${date(e.at)}, `}${time(e.at)}</span></a></li>`).join('')}</ul></div>` : '<div class="note"><p>Событий пока нет. Они появятся, когда игроки из трекера зайдут в Rust.</p></div>'}`);
}

// ---------- Серверы ----------
let played = null;
function serversView(r) {
  played = r;
  r.list = unpack(r);
  document.title = 'Серверы · Трекер Rust';
  const who = new Map(data.players.map(p => [p.id, p])), now = Date.now(), from = nextDay(now, 1 - r.days);
  const servers = [...Map.groupBy(r.list.filter(s => who.has(s.who)), s => s.label)].map(([name, l]) => ({ name, l, ms: sum(l, from, now), on: data.players.filter(p => p.state === 'rust' && p.here?.label === name) })).sort((a, b) => b.on.length - a.on.length || b.ms - a.ms);
  const shown = servers.slice(0, look.all ? 200 : 12), ticks = dateTicks(from, now);
  shell('servers', band('Серверы', { count: servers.length || '', side: scopes() + switcher('servers_days', PERIODS.slice(0, 2), r.days) }), `${shown.length ? shown.map(x => `<section class="card"><div class="split first"><h2>${esc(x.name)}</h2>${x.on.length ? pillHtml({ kind: 'rust', pill: `Сейчас: ${x.on.map(p => p.nick).join(', ')}` }) : ''}</div>
      ${lanes([...Map.groupBy(x.l, s => s.who)].map(([id, l]) => ({ name: `<a href="#/p/${who.get(id).steam_id}">${esc(who.get(id).nick)}</a>`, list: l, ms: sum(l, from, now) })).sort((a, b) => b.ms - a.ms).map(p => ({ ...p, end: hours(p.ms) })), from, now, ticks, ['', ''])}</section>`).join('') : `<div class="note"><p>За ${r.days} дней никто из этого списка не был на серверах.</p></div>`}
    ${servers.length > 12 ? `<button data-act="more_servers">${look.all ? 'Свернуть' : `Показать все: ${servers.length}`}</button>` : ''}`);
  setPlaces(app);
}

// ---------- Кто меня убил ----------
function killsView() {
  document.title = 'Кто меня убил · Трекер Rust';
  const have = new Map(data.players.map(p => [p.steam_id, p]));
  shell('kills', band('Кто меня убил', { count: kills?.length || '' }), `<section class="card"><p>Rust пишет в свой лог ник и SteamID каждого, кто вас убил. Выберите этот файл, и вы сможете открыть профиль любого убийцы.</p>
    <p class="dim">Где искать: Steam → Библиотека → правой кнопкой на Rust → Управление → Просмотреть локальные файлы → output_log.txt. Файл читается прямо в браузере и никуда не отправляется. Rust начинает лог заново при каждом запуске игры.</p>
    <label class="button"><input id="log" type="file" accept=".txt" hidden>Выбрать output_log.txt</label></section>
    ${kills ? kills.length ? `<section class="card"><table><thead><tr><th>Ник</th><th>Убил вас</th><th></th></tr></thead><tbody>${kills.map(k => `<tr><td>${esc(k.nick)}<div class="sub num">${k.id}</div></td><td class="num">${k.n} ${plural(k.n, 'раз', 'раза', 'раз')}</td><td class="end">${have.has(k.id) ? `<a href="#/p/${k.id}">Профиль</a>` : `<a href="#/p/${k.id}">Профиль</a> <button data-act="add_killer" data-id="${k.id}">Записывать историю</button>`}</td></tr>`).join('')}</tbody></table></section>` : '<div class="note"><p>В этом файле нет смертей от игроков.</p></div>' : ''}`);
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

// ---------- Уведомления ----------
const KINDS = [['launch', 'Запустил Rust', '🎮'], ['queue', 'Стоит в очереди', '⏳'], ['join', 'Зашёл на сервер', '🟢'], ['leave', 'Вышел с сервера', '⚪️'], ['move', 'Сменил сервер', '🔵'], ['nick', 'Сменил ник', '✏️'], ['ban', 'Получил бан', '⛔️']];
const heard = me => (me.tg && me.alerts) || me.discord;
function waysHtml(me) {
  return `<div class="checks"><label class="check"><input type="checkbox" data-alert="on" ${me.tg && me.alerts ? 'checked' : ''} ${me.tg ? '' : 'disabled'}> Telegram</label><label class="check"><input type="checkbox" data-alert="discord" ${me.discord ? 'checked' : ''}> Discord</label></div>
    ${me.tg ? '' : `<p class="sub">Telegram привяжите <a href="${SPQR}#/me" target="_blank">в профиле SPQR</a>, здесь он появится в течение 10 минут.</p>`}
    <div id="kinds" ${heard(me) ? '' : 'hidden'}><h3>О чём</h3><div class="checks">${KINDS.map(([k, t]) => `<label class="check"><input type="checkbox" data-alert="${k}" ${me.kinds.includes(k) ? 'checked' : ''}> ${t}</label>`).join('')}</div></div>`;
}
function alertsView() {
  document.title = 'Уведомления · Трекер Rust';
  const teams = [...new Set(data.players.map(p => p.grp).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru')), list = [...data.players].sort((a, b) => b.alert - a.alert || a.nick.localeCompare(b.nick, 'ru'));
  shell('alerts', band('Уведомления', { side: scopes() }), `<section class="card"><h2>Присылать в личку</h2>${waysHtml(data.me)}</section>
    <h2>О ком сообщать</h2>${teams.length ? `<div class="list"><ul class="rows">${teams.map(t => `<li><label class="row pickrow"><span class="face team-face">${icon('squads', 22)}</span><span class="name cut">${esc(t)} <span class="dim">вся команда</span></span><input type="checkbox" data-watch="${esc(t)}" ${data.watched.includes(t) ? 'checked' : ''}></label></li>`).join('')}</ul></div>` : ''}
    ${list.length ? `<div class="list"><ul class="rows">${list.map(p => `<li><label class="row pickrow">${face(p)}<span class="name cut">${esc(p.nick)}</span><input type="checkbox" data-bell="${p.id}" ${p.alert ? 'checked' : ''}></label></li>`).join('')}</ul></div>` : '<div class="note"><p>В этом списке пока никого нет.</p></div>'}`);
}

// ---------- Тест уведомлений ----------
let sent = [], probe = { id: '', server: '', way: '' };
function devView() {
  if (!data.me.owner) return playersView();
  document.title = 'Тест · Трекер Rust';
  const servers = [...new Set(data.recent.map(s => s.label).filter(Boolean))].slice(0, 30);
  probe.way ||= data.me.discord ? data.me.tg ? 'both' : 'discord' : 'tg';
  probe.server ||= data.recent.at(-1)?.label || 'Rustoria.co - EU Long';
  shell('dev', band('Тест уведомлений', { lead: '<span class="dim">Приходят только вам, в личку от бота SPQR</span>' }), `<section class="card"><div class="fields"><label>Куда<select id="probe-way">${[['tg', 'Telegram'], ['discord', 'Discord'], ['both', 'Telegram и Discord']].map(([v, t]) => `<option value="${v}" ${v === probe.way ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label>Игрок<select id="probe-id"><option value="">Тестовый игрок</option>${data.players.map(p => `<option value="${p.id}" ${String(p.id) === probe.id ? 'selected' : ''}>${esc(p.nick)}</option>`).join('')}</select></label>
      <label>Сервер<input id="probe-server" value="${esc(probe.server)}" maxlength="100" list="probe-servers" autocomplete="off"><datalist id="probe-servers">${servers.map(x => `<option value="${esc(x)}">`).join('')}</datalist></label></div>
      <h3>Одно событие</h3><div class="links">${KINDS.map(([k, t, m]) => `<button data-act="probe" data-kinds="${k}">${m} ${t}</button>`).join('')}</div>
      <h3>Как в жизни</h3><div class="links"><button data-act="probe_story">Зашёл → сменил сервер → вышел</button><button data-act="probe" data-kinds="join,nick,ban">Три события в одном сообщении</button><button data-act="probe_team">Команда из 5: зашли двое, вышли двое</button></div></section>
    <section class="card"><h2>Отправлено</h2><div id="sent"></div></section>`);
  sentView();
}
function sentView() {
  const box = document.getElementById('sent');
  if (box) box.innerHTML = sent.length ? `<ul class="sent">${sent.map(x => `<li><span class="num dim">${new Date(x.at).toLocaleTimeString('ru')}</span><div class="${x.bad ? 'warn' : ''}">${esc(x.text).replaceAll('\n', '<br>')}${x.fail ? `<div class="warn">${esc(x.fail)}</div>` : ''}${x.off && !x.fail ? `<div class="sub">Вживую не придёт: выключено в уведомлениях</div>` : ''}</div></li>`).join('')}</ul>` : `<div class="empty">${icon('send', 24)}Пока ничего</div>`;
}
async function sendProbe(kinds, server, team = {}) {
  probe = { way: document.getElementById('probe-way')?.value ?? probe.way, id: document.getElementById('probe-id')?.value ?? probe.id, server: document.getElementById('probe-server')?.value.trim() || probe.server };
  const { kinds: mine } = data.me, { way, ...rest } = probe, live = (way !== 'discord' && data.me.tg && data.me.alerts) || (way !== 'tg' && data.me.discord);
  try { const r = await call('test_event', { ...rest, ...team, ...(server && { server }), kinds, tg: way !== 'discord', discord: way !== 'tg' }); sent.unshift({ at: Date.now(), text: r.text, fail: r.bad, off: !live || kinds.every(k => !mine.includes(k)) }); }
  catch (e) { sent.unshift({ at: Date.now(), text: e.message, bad: true }); sentView(); throw e; }
  sent = sent.slice(0, 20); sentView();
}

// ---------- Настройки ----------
function settingsView() {
  document.title = 'Настройки · Трекер Rust';
  const verdict = !data.hasKey ? '' : !data.addrTotal ? 'Пока никто из ваших игроков не был в Rust, проверить нечего.'
    : data.addrSeen ? `Steam показал сервер в ${data.addrSeen} из ${data.addrTotal} проверок.` : `Steam ни разу не показал сервер за ${data.addrTotal} ${plural(data.addrTotal, 'проверку', 'проверки', 'проверок')}.`;
  const { me } = data;
  shell('settings', band('Настройки'), `${me.owner ? `<section class="card"><h2>Ключ Steam</h2>
    <p>С ключом трекер спрашивает у Steam, на каком сервере играет человек, и показывает онлайн серверов, часы в Rust, убийства и смерти. Без ключа видно только, что он в Rust.</p>
    <p class="dim">Ключ бесплатный: <a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noopener noreferrer">steamcommunity.com/dev/apikey</a>. В поле домена впишите любое имя. Сохранённый ключ сайт больше никому не показывает.</p>
    ${verdict ? `<div class="note"><p>Ключ сохранён. ${verdict}</p></div>` : ''}
    <form class="bar" data-form="steam_key"><label class="grow">${data.hasKey ? 'Новый ключ' : 'Ключ'}<input name="key" type="password" autocomplete="off" spellcheck="false" required></label><button class="main">Сохранить ключ</button>${data.hasKey ? '<button type="button" class="plain" data-act="drop_key">Удалить ключ</button>' : ''}</form>
    </section>` : ''}
    <div class="links"><span class="dim">Вы вошли как ${esc(me.name)}</span><button data-act="logout">Выйти</button></div>`);
}

// ---------- Работа страницы ----------
const views = { '': playersView, squads: squadsView, kills: killsView, settings: settingsView, alerts: alertsView, dev: devView };
let turn = 0;
async function render() {
  const mine = ++turn, [tab, id] = route();
  shared = tab === 'r';
  if (shared) {
    app.innerHTML = '<p class="wait dim">Загрузка…</p>';
    try { const r = await call('shared', { token: id }); if (mine === turn) playerView(r); }
    catch (e) { if (mine === turn) app.innerHTML = `<div class="login"><h1>Отчёт не открылся</h1><p>${esc(e.message)}</p></div>`; }
    return;
  }
  if (token && !hasSpqr()) setToken(''); // вышли на сайте SPQR: здесь тоже
  if (!token && !tried && hasSpqr() && !store.get('tracker-out')) {
    app.innerHTML = '<p class="wait dim">Вхожу через SPQR…</p>';
    try { await enterSpqr(); } catch (e) { loginNote = e.message; }
    if (mine !== turn) return;
  }
  if (!token) return loginView();
  try {
    if (!data) { app.innerHTML = '<p class="wait dim">Загрузка…</p>'; await load(); }
    if (!data) return;
    if (tab === 'p') { app.querySelector('main')?.setAttribute('aria-busy', 'true'); const p = await call('profile', { id }); if (mine === turn) playerView(p); }
    else if (tab === 'squad') { const r = await call('squad', { name: decodeURIComponent(id || '') }); if (mine === turn) squadView(r); }
    else if (tab === 'servers') { look.all = false; const r = await call('servers', { days: played?.days || 7 }); if (mine === turn) serversView(r); }
    else if (tab === 'events') { const l = await call('events'); if (mine === turn) eventsView(l); }
    else if (tab === 'search') {
      const q = decodeURIComponent(id || '');
      shell('', band('Поиск'), `${findForm(q)}<p class="dim">Ищу в Steam…</p>`);
      const r = await call('search', { q });
      if (mine !== turn) return;
      if (r.open) {
        if (!data.players.some(p => p.steam_id === r.open)) { await call('follow', { id: r.open }); await load(); toast(`Добавляю в ${scope === 'all' ? 'общий' : 'мой'} список и собираю историю`); }
        return void location.replace(`#/p/${r.open}`);
      }
      found = r; searchView(q);
    }
    else if (mine === turn) (views[tab] || playersView)();
  } catch (e) {
    if (mine !== turn || !token) return;
    if (data) shell('', band('Не получилось открыть'), `<p>${esc(e.message)}</p>`);
    else app.innerHTML = `<div class="login"><h1>Не получилось загрузить</h1><p>${esc(e.message)}</p><button data-act="retry">Повторить</button></div>`;
  }
}
async function refresh() {
  if (!token || !data || document.hidden || shared) return;
  try { await load(); } catch { return syncText(); }
  const [tab] = route();
  syncText();
  if (tab === '') { if (document.getElementById('list')) listView(); }
  else if (tab === 'squads') { const box = document.getElementById('teams'); if (box) box.innerHTML = teamsHtml(); }
  else if (tab === 'squad' && squad) { try { const r = await call('squad', { name: squad.name }), box = document.getElementById('roster'); if (!box || route()[0] !== 'squad' || r.name !== squad.name) return; squad = r; box.innerHTML = rosterHtml(r); document.querySelector('.band').outerHTML = teamBand(r); } catch {} }
  else if (tab === 'events') { try { eventsView(await call('events')); } catch {} }
}
const forms = {
  async find(f) { const next = `#/search/${encodeURIComponent(f.q.trim())}`; if (location.hash === next) await render(); else location.hash = next; },
  async save(f) { await call('save', { ...f, id: current.player.id, scope: current.player.where }); await load(); await render(); toast('Сохранено'); },
  async follow_many(f, all) {
    const r = await call('follow_many', { grp: f.grp, list: [...all.getAll('pick'), f.list].join('\n') });
    await load();
    toast([r.added && `Добавлено: ${r.added}`, r.moved && `Уже были в трекере, собраны в команду: ${r.moved}`, r.bad.length && `Не нашёл в Steam: ${r.bad.join(', ')}`].filter(Boolean).join('. '));
    const next = `#/squad/${encodeURIComponent(f.grp.trim())}`;
    if (!r.added && !r.moved) return;
    if (location.hash === next) await render(); else location.hash = next;
  },
  async link(f) { toast('Загружаю всю историю…'); await call('link', { id: current.player.id, person: f.person }); await load(); await render(); toast('Готово, история загружена'); },
  async rename_team(f) { const to = f.to.trim(); await call('rename_team', { name: squad.name, to }); await load(); if (to === squad.name) return; location.hash = `#/squad/${encodeURIComponent(to)}`; toast('Переименована'); },
  async steam_key(f) { await call('steam_key', f); await load(); settingsView(); toast('Ключ сохранён'); },
};
const acts = {
  async poll() { await call('poll'); await load(); await render(); },
  async copy() { await navigator.clipboard.writeText(location.href); toast('Ссылка скопирована'); },
  async join(b) {
    const list = b.dataset.list, all = list === 'all', p = current.player, on = all ? p?.common : p?.mine;
    if (on && !confirm(all ? `Убрать ${p.nick} из общего списка? Он пропадёт у всех, вместе с общей заметкой и сообщениями бота о нём.` : `Убрать ${p.nick} из вашего списка вместе с заметкой? Бот удалит свои сообщения о нём.`)) return;
    await (on ? call('unfollow', { id: p.id, scope: list }) : call('follow', { id: p?.steam_id || current.steam.id, grp: p?.grp || '', scope: list }));
    await load(); await render();
    toast(on ? p.mine && p.common ? 'Убран' : 'Убран. История хранится ещё 7 дней' : all ? 'Добавлен в общий список' : 'Добавлен в ваш список');
  },
  async alert(b) {
    const on = !current.player.alert;
    await call('alert', { id: current.player.id, on });
    current.player.alert = on; b.setAttribute('aria-pressed', on);
    toast(!on ? offNote(current.player.id) : heard(data.me) ? 'Напишу вам в личку' : 'Отмечен, но отправка выключена: включите её под колокольчиком');
    await load();
  },
  async share_list() {
    if (!confirm(`Добавить всех игроков из вашего списка (${data.mine}) в общий? Его видят и меняют все граждане SPQR. Ваши заметки останутся только у вас.`)) return;
    const r = await call('share_list'); await load(); await render();
    toast(r.added ? `Добавлено в общий список: ${r.added}` : 'Все ваши игроки уже в общем списке');
  },
  async probe(b) { await sendProbe(b.dataset.kinds.split(',')); toast(sent[0].fail ? 'Дошло не всё, смотрите ниже' : 'Отправлено, проверьте личку'); },
  async probe_team() {
    for (const [i, [k, count]] of [['join', 1], ['join', 2], ['leave', 1], ['leave', 0]].entries()) { if (i) await new Promise(f => setTimeout(f, 4000)); await sendProbe([k], null, { team: 'Тестовая команда', count }); }
    toast('Сценарий закончен');
  },
  async probe_story() {
    const from = document.getElementById('probe-server').value.trim() || probe.server, to = data.recent.map(s => s.label).find(x => x && x !== from) || (from === 'Rustoria.co - EU Long' ? 'Rustoria.co - EU East Long' : 'Rustoria.co - EU Long');
    for (const k of ['join', 'move', 'leave']) { if (k !== 'join') await new Promise(f => setTimeout(f, 5000)); await sendProbe([k], k === 'join' ? from : to); }
    toast('Сценарий закончен');
  },
  async scope(b) { scope = b.dataset.v; store.set('tracker-list', scope); group = ''; await load(); await render(); },
  async spqr() { await enterSpqr(); await render(); },
  spqr_open() { toast('Войдите на сайте SPQR, трекер откроется сам'); },
  async share() {
    const r = await call('share', { id: current.player?.steam_id || current.steam.id });
    await navigator.clipboard.writeText(`${location.origin}${location.pathname}#/r/${r.token}`);
    toast('Ссылка на отчёт скопирована. Откроется без входа и проработает 3 дня');
  },
  async unlink() { if (!confirm('Отвязать историю серверов от этого профиля Steam?')) return; await call('unlink', { id: current.player.id }); await load(); await render(); toast('Отвязано'); },
  more() { const m = document.getElementById('more'); m.hidden = !m.hidden; },
  async watch_team(b) {
    const on = !squad.watched;
    await call('watch_team', { name: squad.name, on });
    squad.watched = on; b.setAttribute('aria-pressed', on); await load();
    toast(!on ? TEAM_OFF : heard(data.me) ? 'Буду писать о каждом из команды и сколько их на сервере' : 'Слежу, но отправка выключена: включите её под колокольчиком');
  },
  async drop_team() { if (!confirm(`Распустить команду «${squad.name}»? Игроки останутся в списке.`)) return; await call('rename_team', { name: squad.name, to: '' }); await load(); location.hash = '#/squads'; },
  async leave_squad(b) { await call('leave_squad', { id: b.dataset.id }); await load(); if (squad.members.length > 1) await render(); else location.hash = '#/squads'; },
  period(b) { look.days = Number(b.dataset.v); look.all = false; chartsView(); },
  lane(b) { look.only = look.only === b.dataset.key ? null : b.dataset.key; chartsView(); },
  all_servers() { look.all = !look.all; chartsView(); },
  more_servers() { look.all = !look.all; played.sessions && serversView(played); },
  async servers_days(b) { serversView(await call('servers', { days: Number(b.dataset.v) })); },
  async guess_again() { document.getElementById('guesses').innerHTML = '<p class="dim">Ищу похожих…</p>'; await loadGuesses(true); },
  async link(b) { toast('Загружаю всю историю…'); await call('link', { id: current.player.id, person: b.dataset.id }); await load(); await render(); toast('Готово, история загружена'); },
  async add_killer(b) { await call('follow', { id: b.dataset.id, grp: 'Убийцы' }); await load(); killsView(); toast('Добавлен в группу «Убийцы»'); },
  async drop_key() { await call('steam_key', { key: '' }); await load(); settingsView(); },
  async logout() { await call('logout').catch(() => {}); setToken(''); store.set('tracker-out', '1'); data = null; await render(); },
  async retry() { await render(); },
};
async function guarded(button, fn) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try { await fn(); } catch (e) { toast(e.message); } finally { if (button) button.disabled = false; }
}
document.addEventListener('submit', e => { e.preventDefault(); const f = e.target; guarded(f.querySelector('button.main, button:not([type])'), () => { const all = new FormData(f); return forms[f.dataset.form](Object.fromEntries(all), all); }); });
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) guarded(b, () => acts[b.dataset.act](b)); });
// Подсказка на полосах графика: наведение или касание
const tip = document.getElementById('tip');
function showTip(e) {
  const el = e.target.closest?.('[data-tip]');
  tip.hidden = !el?.dataset.tip;
  if (tip.hidden) return;
  tip.textContent = el.dataset.tip;
  tip.style.left = `${Math.max(8, Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8))}px`;
  tip.style.top = `${e.clientY + tip.offsetHeight + 24 > innerHeight ? e.clientY - tip.offsetHeight - 12 : e.clientY + 18}px`;
}
document.addEventListener('pointermove', showTip);
document.addEventListener('pointerdown', showTip);
addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });
let wide = innerWidth;
addEventListener('resize', () => { if (Math.abs(innerWidth - wide) > 40) { wide = innerWidth; chartsView(); } });
async function saveAlerts(box) {
  const all = [...document.querySelectorAll('[data-alert]')], on = k => all.find(x => x.dataset.alert === k).checked;
  try { await call('alerts', { on: data.me.tg ? on('on') : data.me.alerts, discord: on('discord'), kinds: KINDS.map(k => k[0]).filter(on) }); await load(); document.getElementById('kinds').hidden = !heard(data.me); document.querySelector('.bell').classList.toggle('live', heard(data.me)); } catch (e) { box.checked = !box.checked; toast(e.message); }
}
// Вошли в соседней вкладке кнопкой из бота: эта тоже открывается
addEventListener('storage', async e => {
  // Или вошли на сайте SPQR в соседней вкладке
  if (e.key === SPQR_KEY && e.newValue && !token) { try { await enterSpqr(); } catch (err) { loginNote = err.message; } return void render(); }
  if (e.key === SPQR_KEY && !e.newValue && token) { setToken(''); data = null; return void render(); }
  if (e.key === 'tracker-token' && e.newValue && !token) { setToken(e.newValue); data = null; render(); }
});
const TEAM_OFF = 'Больше не слежу. Через минуту бот удалит сообщения о команде';
// Игрок может остаться под слежением вместе с командой: тогда сообщения о нём не удаляются
const offNote = id => data.players.some(p => String(p.id) === String(id) && p.grp && data.watched.includes(p.grp)) ? 'Отметка снята, но вы следите за его командой' : 'Больше не сообщаю. Через минуту бот удалит сообщения о нём';
async function saveBell(box) {
  try { await (box.dataset.watch ? call('watch_team', { name: box.dataset.watch, on: box.checked }) : call('alert', { id: box.dataset.bell, on: box.checked })); await load(); if (!box.checked) toast(box.dataset.watch ? TEAM_OFF : offNote(box.dataset.bell)); else if (!heard(data.me)) toast('Отмечен, но отправка выключена'); } catch (e) { box.checked = !box.checked; toast(e.message); }
}
document.addEventListener('change', e => { if (e.target.dataset.alert) saveAlerts(e.target); if (e.target.dataset.bell || e.target.dataset.watch) saveBell(e.target); if (e.target.id === 'grp') { group = e.target.value; listView(); } if (e.target.id === 'log' && e.target.files[0]) readLog(e.target.files[0]); });
addEventListener('hashchange', () => { scrollTo(0, 0); render(); });
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 20_000);
setInterval(syncText, 20_000);
render();
