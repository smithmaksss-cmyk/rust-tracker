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
  if (r.status === 401 && token && !['login', 'setup', 'shared'].includes(action)) { setToken(''); render(); }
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
const placeText = s => s.label || (s.place === 'hours' ? 'Примерно, по счётчику часов' : 'Сервер скрыт');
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
let data = null, group = '', kills = null, found = null, shared = false;
const route = () => location.hash.replace(/^#\/?/, '').split('/');

function shell(tab, html) {
  if (shared) {
    app.innerHTML = `<header><span class="brand">Трекер Rust</span><span class="dim">Отчёт об игроке по временной ссылке</span></header><main>${html}</main>`;
    return;
  }
  const link = (id, text) => `<a href="#/${id}" ${tab === id ? 'aria-current="page"' : ''}>${text}</a>`;
  app.innerHTML = `<header>
    <a class="brand" href="#/">Трекер Rust</a>
    <nav>${link('', 'Игроки')}${link('squads', 'Составы')}${link('events', 'События')}${link('servers', 'Серверы')}${link('kills', 'Кто меня убил')}${link('settings', 'Настройки')}</nav>
    <div class="sync"><span id="sync"></span><button data-act="poll">Обновить</button></div>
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
    ${data.players.length ? `<div class="split"><h2>Записываю историю</h2>${groups.length ? `<select id="grp" aria-label="Состав"><option value="">Все составы</option>${groups.map(g => `<option ${g === group ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>` : ''}</div><div id="list"></div>`
    : '<div class="note"><p>Вставьте ссылку на профиль Steam или SteamID: трекер сразу соберёт всё, что известно об игроке, и начнёт записывать историю. По нику можно найти человека и открыть его профиль.</p></div>'}`);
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
  box.innerHTML = `<div class="axis"><span></span><span></span><span></span><span class="span"><span>${time(from)} вчера</span><span>Игра за сутки</span><span>сейчас</span></span><span class="right">7 дней</span></div>
  <ul class="rows">${list.map(p => {
    const bars = p.ses.filter(s => new Date(s.last) > from).map(s => ({ left: Math.max(0, (new Date(s.start) - from) / DAY * 100), wide: inside(s, from, now) / DAY * 100, s }));
    return `<li><a class="row" href="#/p/${p.steam_id}">${face(p)}
      <div class="cut"><div class="name cut">${esc(p.nick)}</div><div class="sub cut">${esc(p.sub ?? p.grp)}</div></div>
      ${stateHtml(stateOf(p, p.here))}
      <div class="day" role="img" aria-label="За сутки ${hours(bars.reduce((n, b) => n + inside(b.s, from, now), 0))}">${bars.map(b => `<i data-left="${b.left.toFixed(2)}" data-wide="${b.wide.toFixed(2)}" title="${time(b.s.start)}–${time(b.s.last)}, ${esc(placeText(b.s))}"></i>`).join('')}</div>
      <div class="right num">${hours(p.ses.reduce((n, s) => n + inside(s, now - 7 * DAY, now), 0))}</div></a>${extra(p)}</li>`;
  }).join('')}</ul>`;
  // стиль ставим из кода: политика безопасности страницы запрещает его в разметке
  for (const i of box.querySelectorAll('.day i')) { i.style.left = `${i.dataset.left}%`; i.style.width = `${i.dataset.wide}%`; }
}

// ---------- Поиск ----------
function searchView(q) {
  document.title = `${q} · Трекер Rust`;
  const row = p => `<li><a class="row hit" href="#/p/${p.id}">${face(p)}<div class="cut"><div class="name cut">${esc(p.nick)}</div>${p.aka ? `<div class="sub cut">также ${esc(p.aka)}</div>` : ''}</div>${stateHtml(stateOf({ ...p, checked: null }, { label: p.label }))}</a></li>`;
  const { mine, steam, problem } = found;
  shell('', `<h1>Поиск игрока</h1><br>${findForm(q)}
    ${mine.length ? `<h2>Уже в трекере</h2><ul class="rows">${mine.map(row).join('')}</ul>` : ''}
    ${steam.length ? `<h2>Найдены в Steam</h2><p class="dim">Кто сейчас в Rust, стоит первым. Если нужного человека нет, вставьте ссылку на его профиль Steam.</p><ul class="rows">${steam.map(row).join('')}</ul>` : ''}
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
const versus = (k, v) => { const p = Math.round(place(k, v)); return `<div class="sub">${p >= 98 ? 'выше почти всех' : p <= 2 ? 'ниже почти всех' : `выше, чем у ${p}% игроков`}</div>`; };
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
function riskHtml(r) {
  const s = r.steam, g = rates(s), why = [], add = (n, t) => why.push([n, t]), age = Date.parse(s.since) ? (Date.now() - Date.parse(s.since)) / DAY : null, lazy = idle(s);
  if (s.vac) add(40, `VAC-банов: ${s.vac}`);
  if (s.gameBans) add(40, `игровых банов: ${s.gameBans}`);
  if (s.banDays !== null && s.banDays < 365) add(10, 'последний бан был меньше года назад');
  if (age !== null && age < 90) add(25, 'аккаунту Steam меньше трёх месяцев'); else if (age !== null && age < 365) add(15, 'аккаунту Steam меньше года');
  if (s.level !== null && s.level <= 2) add(5, `уровень Steam всего ${s.level}`);
  if (s.hours && s.hours < 100 && g.kd > USUAL.kd[4]) add(15, 'мало часов, но воюет лучше большинства');
  if (g.hs > USUAL.hs[6]) add(20, `в голову попадает чаще почти всех: ${n0(g.hs * 100)}%`); else if (g.hs > USUAL.hs[5]) add(10, `высокая доля попаданий в голову: ${n0(g.hs * 100)}%`);
  if (g.acc > USUAL.acc[6]) add(10, `точность выше почти всех: ${n0(g.acc * 100)}%`);
  if (g.kd > USUAL.kd[6]) add(10, `убийств на смерть больше почти всех: ${n1(g.kd)}`);
  if (g.kph > USUAL.kph[6]) add(10, 'убийств в час больше почти всех');
  if (lazy?.n >= 4) add(10, 'часы похожи на накрученные');
  if (r.nicks.filter(n => Date.now() - new Date(n.first) < 30 * DAY).length >= 4) add(5, 'часто менял ник за последний месяц');
  const sum = why.reduce((n, w) => n + w[0], 0), blind = [!Object.keys(s.stats || {}).length && 'статистика Rust', !s.hours && 'часы', age === null && 'возраст аккаунта'].filter(Boolean);
  const level = sum >= 50 ? 'Высокий' : sum >= 25 ? 'Средний' : blind.length >= 2 ? 'Мало данных' : 'Низкий';
  return `<h2>Риск</h2><p class="big ${sum >= 25 ? 'warn' : ''}">${level}</p>
    ${why.length ? `<ul class="why">${why.sort((a, b) => b[0] - a[0]).map(w => `<li>${esc(w[1])}</li>`).join('')}</ul>` : `<p>${blind.length >= 2 ? '' : 'Ничего подозрительного в открытых данных.'}</p>`}
    ${lazy ? `<p>Накрутка часов: ${lazy.text}.${lazy.low.length ? ` За час игры необычно мало ${lazy.low.join(', ')}.` : ''}</p>` : ''}
    ${blind.length ? `<p class="dim">Игрок скрыл: ${blind.join(', ')}.</p>` : ''}
    <p class="sub">Это признаки, а не доказательство читов. Баны на российских проектах трекер не видит, их проверяет <a href="https://rustbans.ru/" target="_blank" rel="noopener noreferrer">rustbans.ru</a> по SteamID ${esc(s.id)}.</p>`;
}

// Что можно вывести из одних счётчиков, без накопленной истории
function ratiosHtml(s) {
  const h = s.hours, rows = [];
  const g = rates(s), row = (title, k, text) => { if (g[k] !== undefined) rows.push([title, text + versus(k, g[k])]); };
  row('Убийств на одну смерть', 'kd', n1(g.kd));
  row('Пуль попадает в игроков', 'acc', `${n1(g.acc * 100)}%`);
  row('Из них в голову', 'hs', `${n1(g.hs * 100)}%`);
  row('Убийств в час', 'kph', n1(g.kph));
  row('Смертей в час', 'dph', n1(g.dph));
  row('Дерева и камня в час', 'rph', n0(g.rph));
  row('Блоков построено в час', 'bph', n1(g.bph));
  if (s.hours2w !== null) rows.push(['Играет в среднем в день', `${n1(s.hours2w / 14)} ч`]);
  if (s.firstRust && h) {
    const weeks = Math.max(1, (Date.now() - new Date(s.firstRust)) / (7 * DAY)), usual = h / weeks, now = s.hours2w === null ? null : s.hours2w / 2;
    rows.push(['В среднем за всё время', `${n1(usual)} ч в неделю`]);
    if (now !== null && usual > 0) rows.push(['Сейчас играет', now < usual * 0.5 ? 'заметно меньше обычного' : now > usual * 1.5 ? 'заметно больше обычного' : 'примерно как обычно']);
  }
  return rows.length ? `${table(rows)}${Object.keys(g).length ? '<p class="sub">Сравнение с 84 случайными игроками Rust, у которых открыта статистика.</p>' : ''}` : '';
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
  return groups.length ? `<h2>Вся статистика Rust</h2><div class="groups">${groups.map(([title, rows]) => `<div><h3>${title}</h3>${table(rows)}</div>`).join('')}</div>` : '';
}

function daysHtml(days) {
  const cols = [['kill_player', 'Убийств'], ['deaths', 'Смертей'], ['rocket_fired', 'Ракет'], ['harvested_wood', 'Дерево'], ['harvested_stones', 'Камень'], ['acquired_metal.ore', 'Металл'], ['placed_blocks', 'Построено']];
  const rows = days.map((d, i) => ({ ...d, prev: days[i + 1]?.day })).filter(d => Object.keys(d.grown).length);
  return `<h2>Что изменилось между просмотрами</h2>${rows.length ? `<div class="scroll"><table class="tight"><thead><tr><th>Период</th>${cols.map(c => `<th class="end">${c[1]}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, 14).map(d => `<tr><td class="num">${d.prev ? `${shortDate(`${d.prev}T12:00:00`)} – ` : ''}${shortDate(`${d.day}T12:00:00`)}</td>${cols.map(([k]) => `<td class="end num ${d.grown[k] ? '' : 'dim'}">${d.grown[k] ? n0(d.grown[k]) : '0'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : `<p class="dim">${days.length ? 'Статистика обновляется, когда вы открываете эту страницу. С прошлого раза она не изменилась.' : 'Игрок скрыл статистику.'}</p>`}`;
}

// ---------- Закономерности ----------
const pad = h => `${String(h % 24).padStart(2, '0')}:00`;
function patterns(r) {
  const from = Math.max(Date.now() - 28 * DAY, +new Date(r.player.since)), list = r.sessions.filter(s => new Date(s.last) > from && new Date(s.last) - new Date(s.start) >= 5 * 60_000);
  const byDay = new Map(), byHour = Array(24).fill(0);
  let total = 0;
  for (const s of list) for (let t = Math.max(+new Date(s.start), from), end = +new Date(s.last); t < end;) {
    const d = new Date(t), next = Math.min(end, +new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1)), day = +new Date(d.getFullYear(), d.getMonth(), d.getDate());
    byDay.set(day, (byDay.get(day) || 0) + next - t); byHour[d.getHours()] += next - t; total += next - t; t = next;
  }
  const watched = Math.max(1, Math.ceil((Date.now() - from) / DAY));
  if (byDay.size < 3) return { need: 3 - byDay.size, played: byDay.size };
  const rows = [['Играет', `${byDay.size} ${plural(byDay.size, 'день', 'дня', 'дней')} из ${watched}`]];
  const sum4 = h => byHour[h] + byHour[(h + 1) % 24] + byHour[(h + 2) % 24] + byHour[(h + 3) % 24];
  const best = [...Array(24).keys()].reduce((a, h) => (sum4(h) > sum4(a) ? h : a), 0);
  rows.push(['Чаще всего в игре', `${pad(best)}–${pad(best + 4)}, это ${n0(sum4(best) / total * 100)}% его времени`]);
  let quiet = { len: 0, at: 0 };
  for (let h = 0; h < 24; h++) { let len = 0; while (len < 24 && byHour[(h + len) % 24] <= total * 0.01) len++; if (len > quiet.len) quiet = { len, at: h }; }
  if (quiet.len >= 3 && quiet.len < 24) rows.push(['Почти не бывает в игре', `${pad(quiet.at)}–${pad(quiet.at + quiet.len)}`]);
  const long = list.map(s => new Date(s.last) - new Date(s.start)).sort((a, b) => a - b);
  rows.push(['Обычный сеанс', span(long[Math.floor(long.length / 2)])], ['Самый долгий', span(long.at(-1))]);
  if (watched >= 7) {
    const weekend = d => [0, 6].includes(new Date(d).getDay()), days = [...Array(watched).keys()].map(i => { const d = new Date(Date.now() - i * DAY); return +new Date(d.getFullYear(), d.getMonth(), d.getDate()); });
    const mean = f => { const l = days.filter(f); return l.length ? l.reduce((n, d) => n + (byDay.get(d) || 0), 0) / l.length : 0; };
    rows.push(['В будни', `${n1(mean(d => !weekend(d)) / HOUR)} ч в день`], ['В выходные', `${n1(mean(weekend) / HOUR)} ч в день`]);
  }
  const known = list.filter(s => s.label), at = Map.groupBy(known, s => s.label), ms = l => l.reduce((n, s) => n + (new Date(s.last) - new Date(s.start)), 0);
  if (known.length) { const [name, l] = [...at].sort((a, b) => ms(b[1]) - ms(a[1]))[0]; rows.push(['Основной сервер', `${esc(name)}, ${n0(ms(l) / ms(known) * 100)}% известного времени`]); }
  return { rows, watched };
}
function patternsHtml(r) {
  const p = patterns(r);
  return `<h2>Закономерности</h2>${p.rows ? `${table(p.rows)}<p class="sub">По записям за ${p.watched} ${plural(p.watched, 'день', 'дня', 'дней')}, время ваше. Чем дольше идёт запись, тем точнее.</p>`
    : `<p class="dim">Появятся, когда трекер увидит игрока в Rust хотя бы в 3 разных дня. Пока таких дней: ${p.played}.</p>`}`;
}

function friendsHtml(r) {
  const s = r.steam, near = s?.friends?.filter(f => f.near) || [], rest = s?.friends?.filter(f => !f.near) || [];
  const row = (f, sub, end = '') => `<li><a class="row mate" ${shared ? `href="https://steamcommunity.com/profiles/${f.id}" target="_blank" rel="noopener noreferrer"` : `href="#/p/${f.id}"`}>${face(f)}<div class="cut"><div class="name cut">${esc(f.nick)}</div><div class="sub cut">${sub}</div></div><span class="num dim">${end}</span></a></li>`;
  let html = '';
  if (r.mates.length) html += `<h2>Вероятная команда</h2><p class="sub">Друзья Steam, которых трекер видел с ним на одном сервере в одно время.</p><ul class="rows">${r.mates.map(m => row(m, `последний раз ${ago(m.last)}`, '')).join('')}</ul>`;
  if (near.length) html += `<h2>Сейчас на том же сервере</h2><ul class="rows">${near.map(f => row(f, 'друг в Steam')).join('')}</ul>`;
  if (rest.length) html += `<h2>Другие друзья в Rust</h2><ul class="rows">${rest.slice(0, 12).map(f => row(f, esc(f.label || 'сервер скрыт'))).join('')}</ul>`;
  if (!html) html = `<h2>Команда</h2><p class="dim">${!s || (!shared && !data.hasKey) ? 'Нужен ключ Steam.' : !s.friendsOpen ? 'Список друзей закрыт, команду по нему не узнать.' : 'Никто из друзей сейчас не играет в Rust.'}</p>`;
  return html;
}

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
        if (prev && a - prev.b < tiny && prev.dim === !!s.dim) { prev.b = Math.max(prev.b, b); prev.n++; prev.ms += b - a; prev.last = s; } else bars.push({ a, b, n: 1, ms: b - a, s, last: s, dim: !!s.dim });
      }
      const real = s => s.real || s; // на графике по дням сеансы сдвинуты к общим суткам, в подсказке нужны настоящие
      const tip = b => (b.n === 1 ? `${when(real(b.s))}\n${span(real(b.s).last - real(b.s).start)}${row.tip ? `\n${row.tip(b.s)}` : ''}` : `${date(real(b.s).start)}${date(real(b.last).last) === date(real(b.s).start) ? '' : ` – ${date(real(b.last).last)}`}\n${b.n} ${plural(b.n, 'сеанс', 'сеанса', 'сеансов')}, ${span(b.ms)}`);
      const tag = row.key === undefined ? 'div' : 'button';
      return `<${tag} class="lane ${row.on ? 'on' : ''}" ${row.key === undefined ? '' : `type="button" data-act="lane" data-key="${row.key}" aria-pressed="${!!row.on}"`}><span class="cut ${row.quiet ? 'dim' : ''}" ${row.key === undefined ? '' : `title="${row.key}"`}>${row.name}</span><span class="track">${grid}${bars.map(b => `<i class="${b.dim ? 'faint' : ''}" data-left="${at(b.a).toFixed(3)}" data-wide="${((b.b - b.a) / (to - from) * 100).toFixed(3)}" data-tip="${esc(tip(b))}"></i>`).join('')}</span><span class="right num ${row.quiet ? 'dim' : ''}">${row.end}</span></${tag}>`;
    }).join('')}</div>`;
}
// стиль ставим из кода: политика безопасности страницы запрещает его в разметке
function setPlaces(box) {
  for (const e of box.querySelectorAll('[data-left]')) { e.style.left = `${e.dataset.left}%`; if (e.dataset.wide) e.style.width = `${e.dataset.wide}%`; }
  for (const e of box.querySelectorAll('[data-high]')) e.style.height = `${e.dataset.high}%`;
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
const PERIODS = [[7, '7 дней'], [30, '30 дней'], [90, '90 дней'], [0, 'Всё время']];
const switcher = (act, list, now) => `<div class="switch" role="group">${list.map(([v, t]) => `<button type="button" data-act="${act}" data-v="${v}" aria-pressed="${v === now}">${t}</button>`).join('')}</div>`;
let look = { days: 30, all: false, only: null };

function chartsView() {
  const box = document.getElementById('charts');
  if (!box) return;
  const all = current.sessions, now = Date.now(), first = all.reduce((a, s) => Math.min(a, s.start), now);
  const from = look.days ? nextDay(now, 1 - look.days) : dayStart(first), list = all.filter(s => s.last > from), total = Math.round((dayStart(now) - from) / DAY) + 1;
  const byDay = new Map();
  for (const s of list) for (let d = Math.max(dayStart(s.start), from); d < s.last; d = nextDay(d)) byDay.has(d) ? byDay.get(d).push(s) : byDay.set(d, [s]);
  let gap = { ms: 0 }, end = Math.max(from, first);
  for (const s of [...list].sort((a, b) => a.start - b.start)) { if (s.start - end > gap.ms) gap = { ms: s.start - end, a: end, b: s.start }; end = Math.max(end, s.last); }
  if (now - end > gap.ms && !current.here) gap = { ms: now - end, a: end, b: now };
  const played = union(list, from, now), servers = [...Map.groupBy(list, s => s.label || placeText(s))].map(([name, l]) => ({ name, l, ms: sum(l, from, now) })).sort((a, b) => b.ms - a.ms);
  if (!servers.some(x => x.name === look.only)) look.only = null;
  const shown = look.all ? servers : servers.slice(0, 8), dim = s => (look.only && (s.label || placeText(s)) !== look.only ? { ...s, dim: true } : s);
  const fact = (big, text) => `<div><b>${big}</b><span>${text}</span></div>`;
  let html = `<div class="split first"><h2>Сеансы</h2>${switcher('period', PERIODS, look.days)}</div>`;
  if (!list.length) html += `<p class="dim">За этот период он не играл${all[0] ? `. Последний раз был в Rust ${ago(all[0].last)}` : ''}.</p>`;
  else {
    html += `<div class="sums">${fact(hours(played), 'наиграл')}${fact(`${byDay.size} из ${total}`, 'дней играл')}${fact(total - byDay.size, `${plural(total - byDay.size, 'день', 'дня', 'дней')} не играл`)}${gap.ms > HOUR ? fact(gap.ms < 2 * DAY ? hours(gap.ms) : `${Math.floor(gap.ms / DAY)} ${plural(Math.floor(gap.ms / DAY), 'день', 'дня', 'дней')}`, `самый долгий перерыв, ${shortDate(gap.a)} – ${gap.b >= now - 60_000 ? 'сейчас' : shortDate(gap.b)}`) : ''}</div>
      <h3>На каких серверах</h3><p class="sub">Полоса означает, что в это время он был на сервере. Нажмите на сервер, чтобы выделить его ниже.</p>
      ${lanes(shown.map(x => ({ key: esc(x.name), on: x.name === look.only, name: esc(x.name), list: x.l, end: hours(x.ms) })), from, now, dateTicks(from, now), ['Сервер', 'Наиграл'])}
      ${servers.length > 8 ? `<button class="plain small" data-act="all_servers">${look.all ? 'Показать только основные' : `Показать все серверы: ${servers.length}`}</button>` : ''}`;
    if (look.days && look.days <= 30) {
      const rows = Array.from({ length: look.days }, (_, i) => nextDay(now, -i)).filter(d => d >= dayStart(first)), clock = [0, 3, 6, 9, 12, 15, 18, 21].filter(h => innerWidth >= 700 || h % 6 === 0);
      // у каждого дня своя лента: сдвигаем сеансы к общим суткам
      const base = +new Date(2024, 0, 1), shift = (s, d) => ({ ...s, real: s, start: base + Math.max(s.start, d) - d, last: base + Math.min(s.last, nextDay(d)) - d });
      html += `<h3>В какое время суток</h3><p class="sub">Каждая строка — один день, время ваше.</p>
        ${lanes(rows.map(d => { const l = (byDay.get(d) || []).map(dim); return { quiet: !l.length, name: `${weekDay(d)}, ${shortDate(d)}`, end: l.length ? hours(union(l, d, nextDay(d))) : 'не играл', tip: x => x.label || placeText(x), list: l.map(x => shift(x, d)) }; }), base, base + DAY, clock.map(h => ({ t: base + h * HOUR, text: pad(h) })), ['День', 'Наиграл']).replace('class="lanes"', 'class="lanes tight"')}`;
    } else {
      const week = look.days ? 7 : Math.max(7, Math.ceil(total / 52 / 7) * 7), cols = [];
      for (let a = from; a < now; a = nextDay(a, week)) cols.push({ a, b: Math.min(now, nextDay(a, week)), ms: union(list, a, nextDay(a, week)) });
      const top = Math.max(...cols.map(c => c.ms), 1), marks = cols.length > 14 ? Math.ceil(cols.length / (innerWidth < 700 ? 4 : 8)) : innerWidth < 700 ? 4 : 2;
      html += `<h3>Сколько часов ${week === 7 ? 'в неделю' : `за каждые ${week} дней`}</h3><div class="cols-chart" role="img" aria-label="Больше всего ${hours(top)}">${cols.map((c, i) => `<div data-tip="${esc(`${shortDate(c.a)} – ${shortDate(c.b - 1)}\n${c.ms ? hours(c.ms) : 'не играл'}`)}"><i data-high="${(c.ms / top * 100).toFixed(1)}">${c.ms === top ? `<b>${hours(top)}</b>` : ''}</i><span>${i % marks ? '' : shortDate(c.a)}</span></div>`).join('')}</div>`;
    }
  }
  box.innerHTML = html;
  setPlaces(box);
}

const HOW = { nicks: 'автоматически: в Steam и на серверах совпала история смены ников', nick: 'автоматически: совпали ник, сервер и время входа', time: 'автоматически: три раза совпало время входа и выхода, но ник другой', hand: 'вами' };
const linkHtml = p => `<h2>История серверов</h2><p>Привязана ${HOW[p.person_how] || ''}.</p><button class="plain" data-act="unlink">Это другой человек, отвязать</button>`;
// Трекер не уверен, кто это на серверах: выбирает человек
const pickHtml = nick => `<section class="note pick"><h2>Помогите найти его аккаунт на серверах</h2>
  <p>Точно определить, под каким аккаунтом ${esc(nick)} играет на серверах, не получилось: данных из Steam не хватает. Выберите его из похожих, и трекер загрузит всю историю и дальше будет следить за ним.</p>
  <div id="guesses"><p class="dim">Ищу похожих…</p></div>
  <form class="bar" data-form="link"><label class="grow">Нет в списке? Вставьте ссылку на его профиль BattleMetrics<input name="person" placeholder="https://www.battlemetrics.com/players/…" autocomplete="off" required></label><button>Привязать</button></form>
  <p class="sub">Можно ничего не выбирать: когда он зайдёт в Rust и Steam покажет сервер, трекер попробует узнать его сам.</p></section>`;
function guessesView(list) {
  const box = document.getElementById('guesses');
  if (!box) return;
  const mine = current.steam?.hours2w ? Math.round(current.steam.hours2w) : null;
  // Steam сам видел его в Rust. Кто с тех пор на серверы не заходил, тот вряд ли он
  const steamSaw = Math.max(0, ...current.sessions.filter(s => s.place !== 'hours').map(s => s.start)), late = g => !g.now && steamSaw && new Date(g.last) < steamSaw - HOUR;
  list = [...list.filter(g => !late(g)), ...list.filter(late)];
  const why = g => [g.old && 'в Steam раньше был такой ник', g.nicks > 1 && `ники менялись в те же дни: ${g.nicks}`, g.nicks === 1 && g.ok >= 5 && g.ok >= g.seen * 0.6 && 'ник совпадает давно', `за 2 недели ${g.hours2w} ч`].filter(Boolean).join(', ');
  box.innerHTML = `${list.length ? `<p class="sub">${list.length === 1 ? 'Нашёлся один похожий аккаунт.' : `Похожих аккаунтов: ${list.length}, самые вероятные сверху.`}${mine ? ` Для сравнения: в Steam у него ${mine} ч за 2 недели.` : ''}</p>${list.every(late) ? `<p class="warn">Скорее всего, его здесь нет: Steam видел его в Rust ${date(steamSaw)}, а все эти аккаунты последний раз заходили раньше. Надёжнее вставить ссылку ниже или подождать.</p>` : ''}
    <ul class="rows">${list.map(g => `<li><div class="row guess"><div class="cut"><div class="name cut">${esc(g.nick)}</div><div class="sub">${g.now ? '<span class="on">сейчас в игре</span>' : `был ${ago(g.last)}`}, ${why(g)}${late(g) ? '. <span class="warn">Вряд ли он: Steam видел его в игре позже</span>' : ''}</div>${g.also.length ? `<div class="sub">Другие ники: ${esc(g.also.join(', '))}</div>` : ''}<div class="sub">${esc(g.servers.join(' · '))}</div></div><div class="links"><a class="button plain" href="https://www.battlemetrics.com/players/${g.id}" target="_blank" rel="noopener noreferrer">Проверить</a><button data-act="link" data-id="${g.id}">Это он</button></div></div></li>`).join('')}</ul>`
    : '<p>Аккаунтов с такими никами на серверах не нашлось.</p>'}<button class="plain small" data-act="guess_again">Искать заново</button>`;
}
async function loadGuesses(again = false) {
  const id = current.player.id, hash = location.hash;
  try {
    const r = await call('guesses', { id, again });
    if (location.hash !== hash) return;
    if (r.linked) { data = await call('overview'); await render(); toast('Нашёл сам: история загружена'); } else guessesView(r.list);
  } catch (e) { const box = document.getElementById('guesses'); if (box && location.hash === hash) box.innerHTML = `<p class="warn">${esc(e.message)}</p>`; }
}

function playerView(r) {
  r.sessions = unpack(r);
  current = Object.assign(r, { here: ['rust', 'menu'].includes(r.player?.state) && r.player.here });
  if (r.steam && !r.steam.hours) r.steam.hours = r.steam.hours2w = null; // скрытые часы Steam отдаёт нулём
  const p = r.player, s = r.steam, id = p?.steam_id || s.id, nick = p?.nick || s.nick;
  document.title = `${nick} · Трекер Rust`;
  const open = p && r.here && r.sessions.find(x => Math.abs(x.start - new Date(p.here.start)) < 1000);
  const st = p ? stateOf({ ...p, last_rust: r.sessions[0]?.last }, p.here) : stateOf({ state: s.presence === 'Main menu' && s.state === 'rust' ? 'menu' : s.state, presence: s.presence }, { label: s.label });
  const ratios = s ? ratiosHtml(s) : '';
  shell('', `<div class="who">${face({ avatar: s?.avatar || p?.avatar })}<div class="text"><h1>${esc(nick)}</h1><div class="sub">${p ? [p.grp && `<a href="#/squad/${encodeURIComponent(p.grp)}">${esc(p.grp)}</a>`, `история с ${date(r.sessions.reduce((a, x) => Math.min(a, x.start), +new Date(p.created)))}`].filter(Boolean).join(', ') : 'История не записывается'}</div></div>
      <div class="links">${p || shared ? '' : '<button class="main" data-act="follow">Записывать историю</button>'}<a class="button" href="https://steamcommunity.com/profiles/${id}" target="_blank" rel="noopener noreferrer">Steam</a>${shared ? '' : '<button data-act="copy">Скопировать ссылку</button><button data-act="share">Отчёт для друга</button>'}</div></div>
    <br>${stateHtml(st)}<br>
    ${r.problem ? `<p class="warn">${esc(r.problem)}. Показаны последние сохранённые данные.</p>` : ''}
    ${(p ? p.state === 'hidden' : s.state === 'hidden') ? '<div class="note"><p>Профиль Steam закрыт, поэтому игра и сервер в Steam не видны.' + (p?.person ? ' Но история серверов привязана, и трекер всё равно увидит, когда он зайдёт.' : ' Смену ника трекер всё равно заметит.') + '</p></div>' : ''}
    ${p && !p.person && !shared && r.live ? pickHtml(nick) : ''}
    ${p && r.sessions.length ? '<section id="charts"></section>' : ''}
    <div class="cols"><section>
      ${ratios ? `<h2>Что видно по цифрам</h2>${ratios}` : ''}
      ${p ? `${patternsHtml(r)}
        <h2>По дням недели и часам</h2>${r.sessions.length ? '<div class="scroll"><div class="heat" id="heat"></div></div><p class="sub" id="heatnote"></p>' : '<p class="dim">Сеансов пока нет. Первый появится, когда человек зайдёт в Rust.</p>'}
        ${daysHtml(r.days)}
        ${r.sessions.length ? `<h2>Все сеансы списком</h2>${sessionsHtml(r.sessions, open?.id)}` : ''}
`
      : `<h2>Когда играет</h2><p>Steam не хранит, когда человек играл. ${shared ? 'История этого игрока не записывается.' : 'Нажмите «Записывать историю»: трекер найдёт этого игрока на серверах и покажет все его сеансы.'}</p>`}
    </section><section>
      ${s ? `${riskHtml(r)}<h2>Аккаунт</h2>${accountHtml(s)}` : ''}
      ${friendsHtml(r)}
      <h2>Ники</h2><table><tbody>${(r.nicks.length ? r.nicks : [{ nick }]).map(n => `<tr><td>${esc(n.nick)}</td><td class="end dim num">${n.nick === nick ? 'сейчас' : `с ${date(n.first)}`}</td></tr>`).join('')}</tbody></table>
      ${p?.person && !shared ? linkHtml(p) : ''}
      ${p && !shared ? `<h2>Заметки</h2><form class="stack" data-form="save">
        <label>Состав<input name="grp" value="${esc(p.grp)}" maxlength="40" autocomplete="off"></label>
        <label>Заметка<textarea name="note" maxlength="2000">${esc(p.note)}</textarea></label>
        <label class="check"><input type="checkbox" name="notify" ${p.notify ? 'checked' : ''}> Сообщать в Telegram, когда подключим бота</label>
        <div class="links"><button class="main">Сохранить</button><button type="button" class="plain" data-act="remove">Удалить историю</button></div></form>` : ''}
    </section></div>
    ${s ? statsHtml(s.stats || {}) : ''}`);
  if (document.getElementById('guesses')) loadGuesses();
  if (p && r.sessions.length) heatView({ sessions: r.sessions, since: p.since });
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
function heatView(p) {
  const from = Math.max(Date.now() - 28 * DAY, +new Date(p.since)), cells = Array.from({ length: 7 }, () => Array(24).fill(0));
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

// ---------- Составы ----------
const squadForm = (name = '') => `<form class="stack squad" data-form="follow_many">
  ${name ? `<input type="hidden" name="grp" value="${esc(name)}">` : '<label>Название состава<input name="grp" maxlength="40" placeholder="например, соседи с G12" autocomplete="off" required></label>'}
  <label>Игроки: ссылки на Steam или SteamID, каждый с новой строки<textarea name="list" required></textarea></label>
  <div><button class="main">Добавить в состав</button></div></form>`;

function squadsView() {
  document.title = 'Составы · Трекер Rust';
  const squads = [...Map.groupBy(data.players.filter(p => p.grp), p => p.grp)].sort((a, b) => a[0].localeCompare(b[0], 'ru'));
  shell('squads', `<h1>Составы</h1><br><p>Соберите вражеский клан или соседей в один состав. Трекер покажет, кто из них сейчас в игре и в какие часы обычно нет никого.</p>
    ${squads.length ? `<ul class="rows">${squads.map(([name, l]) => {
      const on = l.filter(p => p.state === 'rust').length;
      return `<li><a class="row hit nopic" href="#/squad/${encodeURIComponent(name)}"><div class="cut"><div class="name cut">${esc(name)}</div><div class="sub cut">${l.length} ${plural(l.length, 'игрок', 'игрока', 'игроков')}</div></div>${stateHtml({ live: on > 0, text: on ? `В игре ${on} из ${l.length}` : 'Никого в игре', sub: '' })}</a></li>`;
    }).join('')}</ul>` : ''}
    <h2>Новый состав</h2>${squadForm()}`);
}

// В какие часы в игре хоть кто-то из состава. Считаем по дням, когда записывались уже все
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
function squadView(r) {
  squad = r;
  document.title = `${r.name} · Трекер Rust`;
  const on = r.members.filter(m => m.state === 'rust'), by = Map.groupBy(r.sessions, s => s.player_id), last = Math.max(0, ...r.members.map(m => +new Date(m.last_rust || 0)));
  const blind = r.members.filter(m => m.state === 'hidden' && !by.has(m.id)), w = raidWindow(r.members, r.sessions);
  let raid;
  if (w.left) raid = `<p class="dim">Нужно хотя бы 3 дня записи. Осталось примерно ${w.left > 48 ? `${Math.ceil(w.left / 24)} дня` : `${w.left} ч`}.</p>`;
  else {
    const all = w.win.len === 24, text = all ? 'Состав почти не играет' : `${pad(w.win.at)}–${pad(w.win.at + w.win.len)}`;
    raid = `<p class="big">${text}</p><p>${all ? 'За время записи почти никто не заходил в игру.' : w.good ? `В эти часы кто-то из состава был в игре только в ${n0(w.mean * 100)}% случаев.` : `Полностью тихих часов нет. Это самые спокойные, но кто-то был в игре в ${n0(w.mean * 100)}% случаев.`}</p>
      <div class="hours" id="hours" role="img" aria-label="Как часто в игре хоть кто-то, по часам"></div>
      <p class="sub">Чем выше столбик, тем чаще в этот час кто-то в игре. Данные за ${w.days} ${plural(w.days, 'день', 'дня', 'дней')}, время ваше.${w.weak ? ' Часть игроков добавлена недавно, поэтому окно может оказаться у́же.' : ''}</p>`;
  }
  shell('squads', `<h1>${esc(r.name)}</h1><br>${stateHtml(on.length ? { live: true, text: `В игре ${on.length} из ${r.members.length}`, sub: on.map(m => m.nick).join(', ') } : { text: 'Никого в игре', sub: last ? `последний вышел ${ago(last)}` : '' })}
    <h2>Окно для рейда</h2>${raid}
    ${blind.length ? `<div class="note"><p>Не вижу, когда играют: ${blind.map(m => `<a href="#/p/${m.steam_id}">${esc(m.nick)}</a>`).join(', ')}. Профили закрыты, и в окне для рейда они не учтены.</p></div>` : ''}
    <h2>Игроки</h2><div id="members" class="members"></div>
    <h2>Добавить в этот состав</h2>${squadForm(r.name)}`);
  const rank = m => (m.state === 'rust' ? 0 : 1);
  playerRows(document.getElementById('members'), r.members.map(m => ({ ...m, sub: '', ses: by.get(m.id) || [] })).sort((a, b) => rank(a) - rank(b) || new Date(b.last_rust || 0) - new Date(a.last_rust || 0)),
    p => `<button class="plain small" data-act="leave_squad" data-id="${p.id}">Убрать</button>`);
  const box = document.getElementById('hours');
  if (box) {
    const quiet = new Set(Array.from({ length: w.win.len }, (_, i) => (w.win.at + i) % 24)), h0 = new Date().getHours();
    box.innerHTML = w.share.map((v, h) => `<div class="${quiet.has(h) ? 'quiet' : ''} ${h === h0 ? 'now' : ''}" title="${pad(h)}, кто-то в игре в ${n0(v * 100)}% случаев"><i data-v="${v}"></i><span>${h % 3 ? '' : h}</span></div>`).join('');
    for (const b of box.querySelectorAll('i')) b.style.height = `${Math.max(2, b.dataset.v * 106)}px`;
  }
}

// ---------- События ----------
function eventsView(list) {
  document.title = 'События · Трекер Rust';
  const say = e => ({ join: `зашёл в игру${e.text ? `: ${esc(e.text)}` : ', сервер скрыт'}`, leave: `вышел из игры${e.text ? `: ${esc(e.text)}` : ''}`, move: `теперь на сервере ${esc(e.text)}`, nick: `сменил ник, раньше был ${esc(e.was)}`, ban: `<span class="warn">получил бан: было ${esc(e.was)}, стало ${esc(e.text)}</span>` })[e.kind];
  shell('events', `<h1>События</h1><br><p class="dim">Кто зашёл, вышел, сменил сервер или ник, получил бан. Сообщения в Telegram пока не подключены, все события собираются здесь.</p>
    ${list.length ? `<ul class="rows">${list.map((e, i) => `<li><a class="row event" href="#/p/${e.steam_id}">${face(e)}<div class="cut"><div class="name cut">${esc(e.nick)}</div><div class="sub">${say(e)}</div></div><span class="num dim">${i && date(list[i - 1].at) === date(e.at) ? '' : `${date(e.at)}, `}${time(e.at)}</span></a></li>`).join('')}</ul>` : '<div class="note"><p>Событий пока нет. Они появятся, когда игроки из трекера зайдут в Rust.</p></div>'}`);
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
  shell('servers', `<div class="split first"><h1>Серверы</h1>${switcher('servers_days', PERIODS.slice(0, 2), r.days)}</div><p class="dim">Где играли люди из вашего трекера. Полоса означает, что игрок в это время был на сервере.</p>
    ${shown.length ? shown.map(x => `<h2>${esc(x.name)}</h2>${x.on.length ? `<p>${stateHtml({ live: true, text: `Сейчас здесь: ${x.on.map(p => p.nick).join(', ')}`, sub: '' })}</p>` : ''}
      ${lanes([...Map.groupBy(x.l, s => s.who)].map(([id, l]) => ({ name: `<a href="#/p/${who.get(id).steam_id}">${esc(who.get(id).nick)}</a>`, list: l, ms: sum(l, from, now) })).sort((a, b) => b.ms - a.ms).map(p => ({ ...p, end: hours(p.ms) })), from, now, ticks, ['Игрок', 'Наиграл'])}`).join('') : `<div class="note"><p>За ${r.days} дней никто из ваших игроков не был на серверах.</p></div>`}
    ${servers.length > 12 ? `<br><button data-act="more_servers">${look.all ? 'Показать только основные' : `Показать все серверы: ${servers.length}`}</button>` : ''}`);
  setPlaces(app);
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
    <h2>Telegram</h2><p>Пока это заглушка: сообщения никуда не отправляются. Все события собираются на странице <a href="#/events">«События»</a>.</p><p class="dim">Отметьте в профилях нужных игроков галочку «Сообщать в Telegram». Когда подключим бота, он начнёт писать о них.</p><button disabled>Подключить бота: скоро</button>
    <h2>Пароль</h2><p>После смены пароля все устройства, кроме этого, выйдут из трекера.</p>
    <form class="bar" data-form="password"><label class="grow">Новый пароль, не короче 10 символов<input name="password" type="password" minlength="10" autocomplete="new-password" required></label><button>Сменить пароль</button></form>
    <br><button class="plain" data-act="logout">Выйти на этом устройстве</button>`);
}

// ---------- Работа страницы ----------
const views = { '': playersView, squads: squadsView, kills: killsView, settings: settingsView };
let turn = 0;
async function render() {
  const mine = ++turn, [tab, id] = route();
  shared = tab === 'r';
  if (shared) {
    app.innerHTML = '<p class="dim"><br>Загрузка…</p>';
    try { const r = await call('shared', { token: id }); if (mine === turn) playerView(r); }
    catch (e) { if (mine === turn) app.innerHTML = `<div class="login"><h1>Отчёт не открылся</h1><p>${esc(e.message)}</p></div>`; }
    return;
  }
  if (tab === 'setup' || !token) return loginView();
  try {
    if (!data) { app.innerHTML = '<p class="dim"><br>Загрузка…</p>'; data = await call('overview'); }
    if (tab === 'p') { app.querySelector('main')?.setAttribute('aria-busy', 'true'); const p = await call('profile', { id }); if (mine === turn) playerView(p); }
    else if (tab === 'squad') { const r = await call('squad', { name: decodeURIComponent(id || '') }); if (mine === turn) squadView(r); }
    else if (tab === 'servers') { look.all = false; const r = await call('servers', { days: played?.days || 7 }); if (mine === turn) serversView(r); }
    else if (tab === 'events') { const l = await call('events'); if (mine === turn) eventsView(l); }
    else if (tab === 'search') {
      const q = decodeURIComponent(id || '');
      shell('', `<h1>Поиск игрока</h1><br>${findForm(q)}<p class="dim">Ищу в Steam…</p>`);
      const r = await call('search', { q });
      if (mine !== turn) return;
      if (r.open) {
        if (!data.players.some(p => p.steam_id === r.open)) { await call('follow', { id: r.open }); data = await call('overview'); toast('Собираю данные и записываю историю'); }
        return void location.replace(`#/p/${r.open}`);
      }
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
  if (!token || !data || document.hidden || shared) return;
  try { data = await call('overview'); } catch { return syncText(); }
  const [tab] = route();
  syncText();
  if (tab === '') { if (document.getElementById('list')) listView(); }
  else if (tab === 'events') { try { eventsView(await call('events')); } catch {} }
}
const forms = {
  async setup(f) { setToken((await call('setup', f)).token); data = null; history.replaceState(null, '', '#/'); await render(); },
  async login(f) { setToken((await call('login', f)).token); data = null; await render(); },
  async find(f) { const next = `#/search/${encodeURIComponent(f.q.trim())}`; if (location.hash === next) await render(); else location.hash = next; },
  async save(f) { await call('save', { ...f, notify: f.notify === 'on', id: current.player.id }); data = await call('overview'); await render(); toast('Сохранено'); },
  async follow_many(f) {
    const r = await call('follow_many', f);
    data = await call('overview');
    toast([r.added && `Добавлено: ${r.added}`, r.moved && `Уже были в трекере, перенесены в состав: ${r.moved}`, r.bad.length && `Не нашёл в Steam: ${r.bad.join(', ')}`].filter(Boolean).join('. '));
    const next = `#/squad/${encodeURIComponent(f.grp.trim())}`;
    if (!r.added && !r.moved) return;
    if (location.hash === next) await render(); else location.hash = next;
  },
  async link(f) { toast('Загружаю всю историю…'); await call('link', { id: current.player.id, person: f.person }); data = await call('overview'); await render(); toast('Готово, история загружена'); },
  async steam_key(f) { await call('steam_key', f); data = await call('overview'); settingsView(); toast('Ключ сохранён'); },
  async password(f) { setToken((await call('password', f)).token); settingsView(); toast('Пароль изменён'); },
};
const acts = {
  async poll() { await call('poll'); data = await call('overview'); await render(); },
  async copy() { await navigator.clipboard.writeText(location.href); toast('Ссылка скопирована'); },
  async follow() { await call('follow', { id: current.steam.id }); data = await call('overview'); await render(); toast('История записывается'); },
  async remove() { if (!confirm(`Удалить всю записанную историю игрока ${current.player.nick}? Вернуть её не получится.`)) return; await call('remove', { id: current.player.id }); data = await call('overview'); await render(); },
  async share() {
    const r = await call('share', { id: current.player?.steam_id || current.steam.id });
    await navigator.clipboard.writeText(`${location.origin}${location.pathname}#/r/${r.token}`);
    toast('Ссылка на отчёт скопирована. Откроется без пароля и проработает 3 дня');
  },
  async unlink() { if (!confirm('Отвязать историю серверов от этого профиля Steam?')) return; await call('unlink', { id: current.player.id }); data = await call('overview'); await render(); toast('Отвязано'); },
  async leave_squad(b) { await call('leave_squad', { id: b.dataset.id }); data = await call('overview'); if (squad.members.length > 1) await render(); else location.hash = '#/squads'; },
  period(b) { look.days = Number(b.dataset.v); look.all = false; chartsView(); },
  lane(b) { look.only = look.only === b.dataset.key ? null : b.dataset.key; chartsView(); },
  all_servers() { look.all = !look.all; chartsView(); },
  more_servers() { look.all = !look.all; played.sessions && serversView(played); },
  async servers_days(b) { serversView(await call('servers', { days: Number(b.dataset.v) })); },
  async guess_again() { document.getElementById('guesses').innerHTML = '<p class="dim">Ищу похожих…</p>'; await loadGuesses(true); },
  async link(b) { toast('Загружаю всю историю…'); await call('link', { id: current.player.id, person: b.dataset.id }); data = await call('overview'); await render(); toast('Готово, история загружена'); },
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
document.addEventListener('change', e => { if (e.target.id === 'grp') { group = e.target.value; listView(); } if (e.target.id === 'log' && e.target.files[0]) readLog(e.target.files[0]); });
addEventListener('hashchange', () => { scrollTo(0, 0); render(); });
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 60_000);
setInterval(syncText, 20_000);
render();
