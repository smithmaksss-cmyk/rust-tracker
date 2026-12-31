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
  const { mine, steam, there, problem } = found;
  const seen = p => `<li><a class="row pal" href="#/who/${p.id}"><div class="cut"><div class="name cut">${esc(p.nick)}</div>${p.found !== p.nick ? `<div class="sub cut">раньше ${esc(p.found)}</div>` : ''}</div>${p.label ? stateHtml({ live: true, text: p.label, sub: '' }) : `<span class="dim num">был ${ago(p.last)}</span>`}</a></li>`;
  shell('', `<h1>Поиск игрока</h1><br>${findForm(q)}
    ${mine.length ? `<h2>Уже в трекере</h2><ul class="rows">${mine.map(row).join('')}</ul>` : ''}
    ${there.length ? `<h2>Были на ваших серверах</h2><p class="dim">Их видел сам сервер, поэтому видно и невидимок. Steam у них пока неизвестен.</p><ul class="rows">${there.map(seen).join('')}</ul>` : ''}
    ${steam.length ? `<h2>Найдены в Steam</h2><p class="dim">Кто сейчас в Rust, стоит первым. Если нужного человека нет, вставьте ссылку на его профиль Steam.</p><ul class="rows">${steam.map(row).join('')}</ul>` : ''}
    ${problem ? `<br><p class="warn">${esc(problem)}</p>` : !mine.length && !steam.length && !there.length ? '<p>Никого с таким ником не нашлось. Попробуйте вставить ссылку на профиль Steam.</p>' : ''}`);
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
  const rows = days.filter(d => Object.keys(d.grown).length);
  return `<h2>Что сделал по дням</h2>${rows.length ? `<div class="scroll"><table class="tight"><thead><tr><th>День</th>${cols.map(c => `<th class="end">${c[1]}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, 14).map(d => `<tr><td class="num">${date(`${d.day}T12:00:00`)}</td>${cols.map(([k]) => `<td class="end num ${d.grown[k] ? '' : 'dim'}">${d.grown[k] ? n0(d.grown[k]) : '0'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : `<p class="dim">${days.length ? 'С начала записи счётчики ещё не менялись.' : 'Счётчиков пока нет: либо их ещё не проверяли, либо игрок скрыл статистику.'}</p>`}`;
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
  if (r.mates.length) html += `<h2>Вероятная команда</h2><p class="sub">Друзья Steam, которых трекер видел с ним на одном сервере в одно время.</p><ul class="rows">${r.mates.map(m => row(m, `последний раз ${ago(m.last)}`, m.minutes ? span(m.minutes * 60_000) : '')).join('')}</ul>`;
  if (near.length) html += `<h2>Сейчас на том же сервере</h2><ul class="rows">${near.map(f => row(f, 'друг в Steam')).join('')}</ul>`;
  if (rest.length) html += `<h2>Другие друзья в Rust</h2><ul class="rows">${rest.slice(0, 12).map(f => row(f, esc(f.label || 'сервер скрыт'))).join('')}</ul>`;
  if (!html) html = `<h2>Команда</h2><p class="dim">${!s || (!shared && !data.hasKey) ? 'Нужен ключ Steam.' : !s.friendsOpen ? 'Список друзей закрыт, команду по нему не узнать.' : 'Никто из друзей сейчас не играет в Rust.'}</p>`;
  return html;
}

// ---------- История серверов ----------
function serversHtml(i) {
  return `<h2>Серверы за всё время</h2><p class="dim">${n0(i.hours)} ч на ${n0(i.count)} ${plural(i.count, 'сервере', 'серверах', 'серверах')}, известен с ${date(i.known)}</p>
    <div class="scroll"><table class="tight"><thead><tr><th>Сервер</th><th class="end">Наиграл</th><th class="end">Последний раз</th></tr></thead><tbody>${i.servers.slice(0, 15).map(s => `<tr><td>${esc(s.name)}</td><td class="end num">${n0(s.hours)} ч</td><td class="end num dim">${date(s.last)}</td></tr>`).join('')}</tbody></table></div>`;
}
const personLink = x => (x.steam_id ? `#/p/${x.steam_id}` : `#/who/${x.id}`);
function palsHtml(list) {
  if (!list?.length) return '';
  return `<h2>Играют в одно время</h2><p class="sub">Процент: насколько совпадает их время на ваших серверах за 45 дней. Сверху люди с тем же клан-тегом. Чем больше общих дней, тем вероятнее одна команда, но часть совпадений случайна.</p>
    <ul class="rows">${list.map(x => { const inner = `<div class="cut"><div class="name cut">${esc(x.nick)}${x.tag ? ' <span class="tag">тот же тег</span>' : ''}</div><div class="sub">${x.days ? `вместе ${x.days} ${plural(x.days, 'день', 'дня', 'дней')}, ${span(x.mins * 60_000)}` : 'в одно время не играли'}</div></div><span class="num dim">${x.part}%</span>`; return `<li>${shared ? `<div class="row pal">${inner}</div>` : `<a class="row pal" href="${personLink(x)}">${inner}</a>`}</li>`; }).join('')}</ul>`;
}
const linkHtml = p => `<h2>История серверов</h2>${p.person ? `<p>Привязана ${{ nick: 'автоматически: совпали ник, сервер и время', time: 'автоматически: три раза совпало время входа и выхода, но ник другой', hand: 'вами' }[p.person_how] || ''}.</p><button class="plain" data-act="unlink">Это другой человек, отвязать</button>`
  : '<p class="dim">Ещё не привязана. Трекер сделает это сам, когда Steam покажет, на каком сервере играет человек.</p>'}`;

let onServer = null, person = null;
function serverView(r) {
  onServer = r;
  const s = r.server, grown = s.back_to ? Math.round((Date.now() - new Date(s.back_to)) / DAY) : 0;
  document.title = `${s.name} · Трекер Rust`;
  shell('servers', `<h1>${esc(s.name)}</h1><br>${stateHtml(s.up === false ? { text: 'Сервер не отвечает', sub: '' } : { live: true, text: `${r.list.length || s.online || 0} из ${s.slots ?? '?'} на сервере`, sub: s.checked ? `список обновлён ${ago(s.checked)}` : '' })}<br>
    ${r.list.length ? `<label class="narrow">Найти в списке<input id="who" type="search" autocomplete="off"></label><br><div id="wholist"></div>` : `<div class="note"><p>${r.live ? 'Списка игроков пока нет. Он появится после ближайшей проверки.' : 'Список игроков недоступен: источник истории серверов не подключён.'}</p></div>`}
    ${grown > 0 ? `<p class="sub">Прошлая история этого сервера собрана за ${grown} ${plural(grown, 'день', 'дня', 'дней')}${grown < 87 ? ' и ещё загружается' : ''}.</p>` : ''}`);
  whoList('');
}
function whoList(q) {
  const box = document.getElementById('wholist');
  if (!box) return;
  const list = onServer.list.filter(x => !q || (x.nick || '').toLowerCase().includes(q.toLowerCase()));
  box.innerHTML = list.length ? `<div class="scroll"><table><thead><tr><th>Игрок</th><th class="end">Зашёл</th><th class="end">За 30 дней здесь</th><th class="end">Дней</th></tr></thead><tbody>${list.map(x => `<tr><td><a href="${personLink(x)}">${esc(x.nick || 'без ника')}</a>${x.steam_id ? ` <span class="tag">${esc(x.grp || 'в трекере')}</span>` : ''}</td><td class="end num">${span(Date.now() - new Date(x.start))} назад</td><td class="end num">${hours((x.mins || 0) * 60_000)}</td><td class="end num">${x.days}</td></tr>`).join('')}</tbody></table></div>` : '<p class="dim">Такого ника на сервере сейчас нет.</p>';
}
function personView(r) {
  person = r;
  const nick = r.nicks[0].nick, open = r.sessions.find(x => x.open), now = Date.now(), total = r.sessions.reduce((n, x) => n + inside(x, now - 7 * DAY, now), 0);
  document.title = `${nick} · Трекер Rust`;
  shell('servers', `<div class="who"><div class="text"><h1>${esc(nick)}</h1><div class="sub">Steam этого игрока пока неизвестен</div></div><div class="links"><button class="main" data-act="find_steam">Найти его Steam</button><button data-act="copy">Скопировать ссылку</button></div></div>
    <br>${stateHtml(open ? { live: true, text: open.label, sub: `уже ${span(now - new Date(open.start))}` } : { text: 'Не на сервере', sub: r.sessions[0] ? `был ${ago(r.sessions[0].last)}` : '' })}<br>
    ${r.problem ? `<p class="warn">${esc(r.problem)}.</p>` : ''}
    <div class="cols"><section>${patternsHtml({ player: r, sessions: r.sessions })}
      <h2>Когда играет</h2><div class="scroll"><div class="heat" id="heat"></div></div><p class="sub" id="heatnote"></p>
      <h2>Сеансы</h2><p class="dim">За 7 дней ${hours(total)}</p>${sessionsHtml(r.sessions, open?.id)}
      ${r.info ? serversHtml(r.info) : ''}</section><section>
      ${palsHtml(r.pals) || '<h2>Играют в одно время</h2><p class="dim">Постоянных напарников на ваших серверах не видно.</p>'}
      <h2>Ники</h2><table><tbody>${r.nicks.map(n => `<tr><td>${esc(n.nick)}</td><td class="end dim num">${date(n.first)} – ${date(n.last)}</td></tr>`).join('')}</tbody></table>
      <h2>Указать Steam</h2><p class="dim">Знаете, кто это? Вставьте ссылку, и история серверов соединится с его профилем Steam.</p>
      <form class="stack" data-form="person_steam"><label>Ссылка на профиль Steam или SteamID<input name="steam" autocomplete="off" required></label><div><button>Привязать</button></div></form></section></div>`);
  heatView({ sessions: r.sessions, since: r.since });
}

function playerView(r) {
  current = r;
  if (r.steam && !r.steam.hours) r.steam.hours = r.steam.hours2w = null; // скрытые часы Steam отдаёт нулём
  const p = r.player, s = r.steam, id = p?.steam_id || s.id, nick = p?.nick || s.nick, now = Date.now(), week = now - 7 * DAY;
  document.title = `${nick} · Трекер Rust`;
  const open = p && ['rust', 'menu'].includes(p.state) && p.here && r.sessions.find(x => +new Date(x.start) === +new Date(p.here.start));
  const st = p ? stateOf({ ...p, last_rust: r.sessions[0]?.last }, p.here) : stateOf({ state: s.presence === 'Main menu' && s.state === 'rust' ? 'menu' : s.state, presence: s.presence }, { label: s.label });
  const total = r.sessions.reduce((n, x) => n + inside(x, week, now), 0);
  const places = [...Map.groupBy(r.sessions.filter(x => x.label), x => x.label)].map(([label, l]) => ({ label, ms: l.reduce((n, x) => n + (new Date(x.last) - new Date(x.start)), 0) })).sort((a, b) => b.ms - a.ms);
  const ratios = s ? ratiosHtml(s) : '';
  shell('', `<div class="who">${face({ avatar: s?.avatar || p?.avatar })}<div class="text"><h1>${esc(nick)}</h1><div class="sub">${p ? [p.grp && `<a href="#/squad/${encodeURIComponent(p.grp)}">${esc(p.grp)}</a>`, `история с ${date(r.sessions.reduce((a, x) => (x.start < a ? x.start : a), p.created))}`].filter(Boolean).join(', ') : 'История не записывается'}</div></div>
      <div class="links">${p || shared ? '' : '<button class="main" data-act="follow">Записывать историю</button>'}<a class="button" href="https://steamcommunity.com/profiles/${id}" target="_blank" rel="noopener noreferrer">Steam</a>${shared ? '' : '<button data-act="copy">Скопировать ссылку</button><button data-act="share">Отчёт для друга</button>'}</div></div>
    <br>${stateHtml(st)}<br>
    ${r.problem ? `<p class="warn">${esc(r.problem)}. Показаны последние сохранённые данные.</p>` : ''}
    ${(p ? p.state === 'hidden' : s.state === 'hidden') ? '<div class="note"><p>Профиль Steam закрыт, поэтому игра и сервер в Steam не видны.' + (p?.person ? ' Но история серверов привязана, и трекер всё равно увидит, когда он зайдёт.' : ' Смену ника трекер всё равно заметит.') + '</p></div>' : ''}
    <div class="cols"><section>
      ${ratios ? `<h2>Что видно по цифрам</h2>${ratios}` : ''}
      ${p ? `${patternsHtml(r)}
        <h2>Когда играет</h2>${r.sessions.length ? '<div class="scroll"><div class="heat" id="heat"></div></div><p class="sub" id="heatnote"></p>' : '<p class="dim">Сеансов пока нет. Первый появится, когда человек зайдёт в Rust.</p>'}
        ${daysHtml(r.days)}
        ${r.sessions.length ? `<h2>Сеансы</h2><p class="dim">За 7 дней ${hours(total)}</p>${sessionsHtml(r.sessions, open?.id)}` : ''}
        ${r.info ? serversHtml(r.info) : places.length ? `<h2>Где играет</h2>${table(places.map(x => [esc(x.label), hours(x.ms)]))}` : ''}`
      : `<h2>Когда играет</h2><p>Steam не хранит, когда человек играл. ${shared ? 'История этого игрока не записывается.' : 'Нажмите «Записывать историю»: трекер начнёт сохранять сеансы, серверы, команду и прирост статистики по дням.'}</p>`}
    </section><section>
      ${s ? `${riskHtml(r)}<h2>Аккаунт</h2>${accountHtml(s)}` : ''}
      ${friendsHtml(r)}${palsHtml(r.pals)}
      <h2>Ники</h2><table><tbody>${(r.nicks.length ? r.nicks : [{ nick }]).map(n => `<tr><td>${esc(n.nick)}</td><td class="end dim num">${n.nick === nick ? 'сейчас' : `с ${date(n.first)}`}</td></tr>`).join('')}</tbody></table>
      ${p && !shared && r.live ? linkHtml(p) : ''}
      ${p && !shared ? `<h2>Заметки</h2><form class="stack" data-form="save">
        <label>Состав<input name="grp" value="${esc(p.grp)}" maxlength="40" autocomplete="off"></label>
        <label>Заметка<textarea name="note" maxlength="2000">${esc(p.note)}</textarea></label>
        <label class="check"><input type="checkbox" name="notify" ${p.notify ? 'checked' : ''}> Сообщать в Telegram, когда подключим бота</label>
        <div class="links"><button class="main">Сохранить</button><button type="button" class="plain" data-act="remove">Удалить историю</button></div></form>` : ''}
    </section></div>
    ${s ? statsHtml(s.stats || {}) : ''}`);
  if (p && r.sessions.length) heatView({ sessions: r.sessions, since: p.since });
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
function serversView() {
  document.title = 'Серверы · Трекер Rust';
  const live = data.players.filter(p => p.state === 'rust').map(p => ({ p, s: p.here }));
  const at = s => live.filter(x => x.s && x.s.place === `${s.ip}:${s.port}`).map(x => x.p);
  const hidden = live.filter(x => !x.s || x.s.place === 'rust').map(x => x.p);
  const people = l => l.map(p => `<a href="#/p/${p.steam_id}">${esc(p.nick)}</a>`).join(', ');
  shell('servers', `<h1>Серверы</h1><br>
    ${data.live ? '<p class="dim">Откройте сервер, чтобы увидеть всех, кто сейчас на нём.</p>' : ''}
    ${data.hasKey ? '' : '<div class="note"><p>Онлайн серверов появится после того, как вы добавите ключ Steam <a href="#/settings">в настройках</a>.</p></div>'}
    <div class="scroll"><table><thead><tr><th>Сервер</th><th>Адрес</th><th class="end">Онлайн</th><th>Ваши игроки</th><th></th></tr></thead><tbody>
    ${data.servers.map(s => `<tr><td>${data.live ? `<a href="#/server/${s.id}">${esc(s.name)}</a>` : esc(s.name)}</td><td class="dim num">${esc(s.host)}:${s.port}</td><td class="end num">${s.up === null || !data.hasKey ? '—' : s.up ? `${s.online} из ${s.slots}` : 'не отвечает'}</td><td>${people(at(s)) || '<span class="dim">никого</span>'}</td><td class="end"><button class="plain" data-act="server_remove" data-id="${s.id}">Удалить</button></td></tr>`).join('')}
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
    <h2>Telegram</h2><p>Пока это заглушка: сообщения никуда не отправляются. Все события собираются на странице <a href="#/events">«События»</a>.</p><p class="dim">Отметьте в профилях нужных игроков галочку «Сообщать в Telegram». Когда подключим бота, он начнёт писать о них.</p><button disabled>Подключить бота: скоро</button>
    <h2>Пароль</h2><p>После смены пароля все устройства, кроме этого, выйдут из трекера.</p>
    <form class="bar" data-form="password"><label class="grow">Новый пароль, не короче 10 символов<input name="password" type="password" minlength="10" autocomplete="new-password" required></label><button>Сменить пароль</button></form>
    <br><button class="plain" data-act="logout">Выйти на этом устройстве</button>`);
}

// ---------- Работа страницы ----------
const views = { '': playersView, squads: squadsView, servers: serversView, kills: killsView, settings: settingsView };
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
    else if (tab === 'server') { const r = await call('server', { id }); if (mine === turn) serverView(r); }
    else if (tab === 'who') { app.querySelector('main')?.setAttribute('aria-busy', 'true'); const r = await call('person', { id }); if (mine !== turn) return; if (r.open) return void location.replace(`#/p/${r.open}`); personView(r); }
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
  else if (tab === 'servers' && !document.activeElement?.closest('form')) serversView();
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
  async person_steam(f) { const r = await call('person_steam', { id: person.id, steam: f.steam }); data = await call('overview'); location.hash = `#/p/${r.id}`; toast('Привязано. История серверов теперь в этом профиле'); },
  async server_add(f) { await call('server_add', f); data = await call('overview'); serversView(); },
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
  async find_steam() { const r = await call('person_steam', { id: person.id }); data = await call('overview'); location.hash = `#/p/${r.id}`; toast('Нашёл: совпали ник и сервер. История теперь в этом профиле'); },
  async unlink() { if (!confirm('Отвязать историю серверов от этого профиля Steam?')) return; await call('unlink', { id: current.player.id }); data = await call('overview'); await render(); toast('Отвязано'); },
  async leave_squad(b) { await call('leave_squad', { id: b.dataset.id }); data = await call('overview'); if (squad.members.length > 1) await render(); else location.hash = '#/squads'; },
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
document.addEventListener('input', e => { if (e.target.id === 'who') whoList(e.target.value.trim()); });
document.addEventListener('change', e => { if (e.target.id === 'grp') { group = e.target.value; listView(); } if (e.target.id === 'log' && e.target.files[0]) readLog(e.target.files[0]); });
addEventListener('hashchange', () => { scrollTo(0, 0); render(); });
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 60_000);
setInterval(syncText, 20_000);
render();
