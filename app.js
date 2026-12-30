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
    : '<div class="note"><p>Вставьте ссылку на профиль Steam или SteamID: трекер сразу соберёт всё, что известно об игроке, и начнёт записывать историю. По нику можно найти человека и открыть его профиль.</p></div>'}`);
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
  return table(facts) + (s.hours === null ? `<p class="sub">${data.hasKey ? Object.keys(s.stats || {}).length ? 'Часы в Rust игрок скрыл в Steam.' : 'Часы и статистику игрок скрыл в Steam.' : 'Часы и статистика появятся, когда вы добавите ключ Steam <a href="#/settings">в настройках</a>.'}</p>` : '');
}

// Что можно вывести из одних счётчиков, без накопленной истории
function ratiosHtml(s) {
  const x = s.stats || {}, h = s.hours, rows = [];
  if (x.kill_player && x.deaths) rows.push(['Убийств на одну смерть', n1(x.kill_player / x.deaths)]);
  if (x.bullet_hit_player && x.bullet_fired) rows.push(['Пуль попадает в игроков', `${n1(x.bullet_hit_player / x.bullet_fired * 100)}%`]);
  if (x.bullet_hit_player && x.headshot) rows.push(['Из них в голову', `${n1(x.headshot / x.bullet_hit_player * 100)}%`]);
  if (h >= 1) {
    if (x.kill_player) rows.push(['Убийств в час', n1(x.kill_player / h)]);
    if (x.deaths) rows.push(['Смертей в час', n1(x.deaths / h)]);
    if (x.harvested_wood || x.harvested_stones) rows.push(['Дерева и камня в час', n0(((x.harvested_wood || 0) + (x.harvested_stones || 0)) / h)]);
  }
  if (s.hours2w !== null) rows.push(['Играет в среднем в день', `${n1(s.hours2w / 14)} ч`]);
  if (s.firstRust && h) {
    const weeks = Math.max(1, (Date.now() - new Date(s.firstRust)) / (7 * DAY)), usual = h / weeks, now = s.hours2w === null ? null : s.hours2w / 2;
    rows.push(['В среднем за всё время', `${n1(usual)} ч в неделю`]);
    if (now !== null && usual > 0) rows.push(['Сейчас играет', now < usual * 0.5 ? 'заметно меньше обычного' : now > usual * 1.5 ? 'заметно больше обычного' : 'примерно как обычно']);
  }
  return rows.length ? table(rows) : '';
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
  const from = Math.max(Date.now() - 28 * DAY, +new Date(r.player.created)), list = r.sessions.filter(s => new Date(s.last) > from && new Date(s.last) - new Date(s.start) >= 5 * 60_000);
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
  const row = (f, sub, end = '') => `<li><a class="row mate" href="#/p/${f.id}">${face(f)}<div class="cut"><div class="name cut">${esc(f.nick)}</div><div class="sub cut">${sub}</div></div><span class="num dim">${end}</span></a></li>`;
  let html = '';
  if (r.mates.length) html += `<h2>Вероятная команда</h2><p class="sub">Друзья Steam, которых трекер видел с ним на одном сервере в одно время.</p><ul class="rows">${r.mates.map(m => row(m, `последний раз ${ago(m.last)}`, m.minutes ? span(m.minutes * 60_000) : '')).join('')}</ul>`;
  if (near.length) html += `<h2>Сейчас на том же сервере</h2><ul class="rows">${near.map(f => row(f, 'друг в Steam')).join('')}</ul>`;
  if (rest.length) html += `<h2>Другие друзья в Rust</h2><ul class="rows">${rest.slice(0, 12).map(f => row(f, esc(f.label || 'сервер скрыт'))).join('')}</ul>`;
  if (!html) html = `<h2>Команда</h2><p class="dim">${!s || !data.hasKey ? 'Нужен ключ Steam.' : !s.friendsOpen ? 'Список друзей закрыт, команду по нему не узнать.' : 'Никто из друзей сейчас не играет в Rust.'}</p>`;
  return html;
}

function playerView(r) {
  current = r;
  if (r.steam && !r.steam.hours) r.steam.hours = r.steam.hours2w = null; // скрытые часы Steam отдаёт нулём
  const p = r.player, s = r.steam, id = p?.steam_id || s.id, nick = p?.nick || s.nick, now = Date.now(), week = now - 7 * DAY;
  document.title = `${nick} · Трекер Rust`;
  const open = p && r.sessions.find(x => x.id === p.session_id);
  const st = p ? stateOf({ ...p, last_rust: r.sessions[0]?.last }, open) : stateOf({ state: s.presence === 'Main menu' && s.state === 'rust' ? 'menu' : s.state, presence: s.presence }, { label: s.label });
  const total = r.sessions.reduce((n, x) => n + inside(x, week, now), 0);
  const places = [...Map.groupBy(r.sessions.filter(x => x.label), x => x.label)].map(([label, l]) => ({ label, ms: l.reduce((n, x) => n + (new Date(x.last) - new Date(x.start)), 0) })).sort((a, b) => b.ms - a.ms);
  const ratios = s ? ratiosHtml(s) : '';
  shell('', `<div class="who">${face({ avatar: s?.avatar || p?.avatar })}<div class="text"><h1>${esc(nick)}</h1><div class="sub">${p ? [p.grp && esc(p.grp), `история с ${date(p.created)}`].filter(Boolean).join(', ') : 'История не записывается'}</div></div>
      <div class="links">${p ? '' : '<button class="main" data-act="follow">Записывать историю</button>'}<a class="button" href="https://steamcommunity.com/profiles/${id}" target="_blank" rel="noopener noreferrer">Steam</a><button data-act="copy">Скопировать ссылку</button></div></div>
    <br>${stateHtml(st)}<br>
    ${r.problem ? `<p class="warn">${esc(r.problem)}. Показаны последние сохранённые данные.</p>` : ''}
    ${(p ? p.state === 'hidden' : s.state === 'hidden') ? '<div class="note"><p>Профиль Steam закрыт, поэтому игра и сервер не видны. Смену ника трекер всё равно заметит.</p></div>' : ''}
    <div class="cols"><section>
      ${ratios ? `<h2>Что видно по цифрам</h2>${ratios}` : ''}
      ${p ? `${patternsHtml(r)}
        <h2>Когда играет</h2>${r.sessions.length ? '<div class="scroll"><div class="heat" id="heat"></div></div><p class="sub" id="heatnote"></p>' : '<p class="dim">Сеансов пока нет. Первый появится, когда человек зайдёт в Rust.</p>'}
        ${daysHtml(r.days)}
        ${r.sessions.length ? `<h2>Сеансы</h2><p class="dim">За 7 дней ${hours(total)}</p>${sessionsHtml(r.sessions, p.session_id)}` : ''}
        ${places.length ? `<h2>Где играет</h2>${table(places.map(x => [esc(x.label), hours(x.ms)]))}` : ''}`
      : '<h2>Когда играет</h2><p>Steam не хранит, когда человек играл. Нажмите «Записывать историю»: трекер начнёт сохранять сеансы, серверы, команду и прирост статистики по дням.</p>'}
    </section><section>
      ${s ? `<h2>Аккаунт</h2>${accountHtml(s)}` : ''}
      ${friendsHtml(r)}
      <h2>Ники</h2><table><tbody>${(r.nicks.length ? r.nicks : [{ nick }]).map(n => `<tr><td>${esc(n.nick)}</td><td class="end dim num">${n.nick === nick ? 'сейчас' : `с ${date(n.first)}`}</td></tr>`).join('')}</tbody></table>
      ${p ? `<h2>Заметки</h2><form class="stack" data-form="save">
        <label>Группа<input name="grp" value="${esc(p.grp)}" maxlength="40" autocomplete="off"></label>
        <label>Заметка<textarea name="note" maxlength="2000">${esc(p.note)}</textarea></label>
        <div class="links"><button class="main">Сохранить</button><button type="button" class="plain" data-act="remove">Удалить историю</button></div></form>` : ''}
    </section></div>
    ${s ? statsHtml(s.stats || {}) : ''}`);
  if (p && r.sessions.length) heatView({ sessions: r.sessions, created: p.created });
}
function sessionsHtml(list, openId) {
  const shown = list.slice(0, 60);
  return `<div class="scroll"><table class="tight"><thead><tr><th>День</th><th>Время</th><th>Длительность</th><th>Сервер</th></tr></thead><tbody>${shown.map((s, i) => {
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
