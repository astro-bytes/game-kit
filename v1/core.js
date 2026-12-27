// Shared by the Astrobytes games, which all load this one file: connections between phones, saved games and the common screens.
// Each game provides APP (its name and settings), Game (its rules, in game.js) and render().
"use strict";
{ // The avatar pictures load on their own, then the screen redraws with them.
  const s = document.createElement('script'); s.src = new URL('avatars.js', document.currentScript.src); s.onload = () => { drawMyFace(); if (room) update(); else if (state) render(); }; document.head.append(s);
}
const $ = id => document.getElementById(id);
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
let seat = null, state = null, room = null, errTimer, removing = null, removeTimer, editing = false;

function showError(msg) {
  (document.querySelector('dialog[open]') || document.body).append($('err')); // an open dialog covers the page
  $('err').textContent = msg; $('err').hidden = false;
  clearTimeout(errTimer); errTimer = setTimeout(() => $('err').hidden = true, 3500);
}

// ---- Connections. The host's phone runs the game and every other phone connects to it. ----
// PeerJS's public server only introduces the phones; the game then travels directly between them.
const PEER_OPTIONS = {};
const peerName = code => `astrobytes-${APP.key}-${code}`;  // APP loads after this file
const BEAT = 3000, SILENCE = 10000;   // how often to say "still here", and when to assume a phone is gone
const RETRY = 3000, GIVE_UP = 15000;
let peer = null, link = null, heard = 0, retryTimer, joinTimer, joining = null;
const guests = new Map();             // connection -> { token, heard }, or { who, heard } while they say which player they are

// No internet: PeerJS's server can't introduce anyone, so phones join by scanning each other's codes instead.
let noNet = !navigator.onLine, netMisses = 0;
function setNet(works) {
  netMisses = works ? 0 : netMisses + 1;
  const gone = !navigator.onLine || (noNet ? !works : netMisses > 1);
  if (gone === noNet) return;
  noNet = gone; drawNoNet();
  if (state) render();
}
const noServer = err => ['network', 'server-error', 'socket-error', 'socket-closed'].includes(err?.type);
async function withScan(go) {
  try { if (typeof Scan === 'undefined') await new Promise((ok, no) => { const js = el('script'); js.src = KIT + 'v1/scan.js'; js.onload = ok; js.onerror = no; document.head.append(js); }); }
  catch { return showError('Save the games for offline first, while you have internet.'); }
  go(Scan);
}
// The home screen swaps the game code for a Scan button.
function drawNoNet() { $('joinForm').hidden = noNet; $('scanJoin').hidden = !noNet; }
// A saved phone can be opened with Wi-Fi but no internet, which the browser calls online, so ask the server.
function checkNet() {
  if (!navigator.onLine) return setNet(false);
  let saved = false; try { saved = !!localStorage.getItem('astrobytes-saved'); } catch { /* private browsing */ }
  if (!saved || seat) return;
  const o = PEER_OPTIONS, url = o.host ? `http://${o.host}:${o.port}${o.path}peerjs/id` : 'https://0.peerjs.com/peerjs/id', stop = new AbortController(), timer = setTimeout(() => stop.abort(), 4000);
  fetch(url, { signal: stop.signal, cache: 'no-store' }).then(() => setNet(true), () => { netMisses = 1; setNet(false); }).finally(() => clearTimeout(timer));
}

function setStatus(text) {
  $('reconnect').textContent = noNet && !room ? 'Scan' : 'Reconnect';
  $('offlineText').textContent = text || ''; $('offline').hidden = !text;
  if (state) render();
}

function disconnect() {
  clearTimeout(retryTimer); clearTimeout(joinTimer);
  joining = null; if (link?.qr) link.close(); link = null;
  const linked = [...guests.keys()].filter(c => c.qr); guests.clear(); for (const c of linked) c.close();
  const old = peer; peer = null; old?.destroy();
}

// --- Host ---
function hostGame(game) {
  disconnect();
  room = game;
  const me = room.players.find(p => p.id === room.host);
  for (const p of room.players) p.online = p === me || !!p.noPhone;
  wearFace(me, myFace());
  seat = { code: room.code, token: me.token };
  history.replaceState(null, '', '#' + room.code);
  update();
  openHostPeer();
}

function openHostPeer() {
  clearTimeout(retryTimer);
  const old = peer; peer = null; old?.destroy();
  // Phones that joined by scanning don't need the server, so they stay.
  for (const c of [...guests.keys()]) if (!c.qr) guests.delete(c);
  for (const p of room.players) p.online = p.id === room.host || !!p.noPhone || [...guests.values()].some(g => g.token === p.token && !g.late);
  // The saved token lets this phone reclaim the same code after a reload.
  const mine = peer = new Peer(peerName(room.code), { ...PEER_OPTIONS, token: room.peerToken });
  const retry = () => { if (peer === mine) { clearTimeout(retryTimer); retryTimer = setTimeout(checkHost, RETRY); } };
  mine.on('open', () => { if (peer === mine) { setNet(true); setStatus(''); } });
  mine.on('connection', conn => {
    conn.on('data', msg => { if (peer === mine) fromGuest(conn, msg); });
    conn.on('close', () => dropGuest(conn));
    conn.on('error', () => dropGuest(conn));
  });
  mine.on('disconnected', () => { if (peer === mine) { setNet(false); setStatus(noNet ? '' : 'Offline. New players can’t join yet…'); retry(); } });
  mine.on('error', err => { if (peer === mine && (mine.disconnected || mine.destroyed)) { if (noServer(err)) setNet(false); setStatus(noNet ? '' : 'Connecting…'); retry(); } });
}

function checkHost() {
  if (!room) return;
  if (!peer || peer.destroyed || !peer.id) openHostPeer();
  else if (peer.disconnected) { try { peer.reconnect(); } catch { openHostPeer(); } }
}

const tell = (conn, msg) => { try { if (conn.open) conn.send(msg); } catch {} };

function fromGuest(conn, msg) {
  if (!msg || typeof msg !== 'object') return;
  let guest = guests.get(conn);
  if (guest) guest.heard = Date.now();
  try {
    if (msg.type === 'join' || msg.type === 'resume') {
      if (guest && !guest.who) return;
      if (msg.type === 'join') freeSeat(msg.name);
      const added = room.players.filter(isFree), known = room.players.some(p => sameName(p.name, msg.name));
      let player = msg.type === 'join' ? added.find(p => p.id === msg.as) : room.players.find(p => p.token === msg.token && p.id !== room.host);
      if (player && msg.type === 'join') { player.noPhone = false; player.token = newToken(); }
      else if (msg.type === 'join' && (msg.as || (msg.pick && !msg.fresh && !known && added.length))) {
        // They may already have a seat (added by the host, or back on another phone), so ask before making a second player.
        guests.set(conn, { who: true, heard: Date.now() });
        return askWho(conn);
      } else if (msg.type === 'join') {
        const n = room.players.length; player = Game.join(room, msg.name);
        if (room.players.length > n && room.phase !== 'lobby') player.late = room.gameId;
      }
      if (!player) return tell(conn, { type: 'gone' });
      for (const [other, g] of guests) if (g.token === player.token) { guests.delete(other); other.close(); }
      guests.set(conn, { token: player.token, heard: Date.now() });
      player.online = true;
      wearFace(player, msg.face);
      tell(conn, { type: 'seat', token: player.token, name: player.name });
      update();
    } else if (msg.type === 'face' && guest) {
      const me = room.players.find(p => p.token === guest.token);
      if (me && !wearFace(me, msg.face)) tell(conn, { type: 'error', text: 'Someone just took that one. Pick another.' });
      update();
    } else if (msg.type === 'act' && guest) {
      const me = room.players.find(p => p.token === guest.token);
      if (!me) return;
      Game.act(room, me, msg.name, msg.body);
      update();
    }
  } catch (err) {
    if (!(err instanceof Game.GameError)) console.error(err);
    tell(conn, { type: 'error', text: err instanceof Game.GameError ? err.message : 'Something went wrong.' });
  }
}

const sameName = (a, b) => { const n = x => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase(); return n(a) === n(b); };
// A seat nobody's phone is using: added by hand, or their phone dropped off.
const isFree = p => p.noPhone || !p.online;
const askWho = conn => tell(conn, { type: 'who', players: room.players.filter(p => isFree(p) && p.id !== room.host).map(p => ({ id: p.id, name: p.name, face: p.face })) });
// A second copy of someone goes away when their phone moves to the right seat. Anyone else keeps their own seat and score.
const isCopy = (keep, extra) => keep.noPhone || room.phase === 'lobby' || extra.late === room.gameId;

// The host moves a phone to the right seat. That seat keeps its score.
function connectPhone(seatId, phoneId) {
  const host = room.players.find(p => p.id === room.host), keep = room.players.find(p => p.id === seatId && p.id !== room.host && isFree(p)), extra = room.players.find(p => p.id === phoneId && !isFree(p) && p !== host);
  if (!keep || !extra) return showError('That changed. Pick again.');
  const token = extra.token, face = extra.face;
  if (isCopy(keep, extra)) { try { Game.act(room, host, 'remove', { id: extra.id }); } catch (err) { return showError(err.message); } }
  else Object.assign(extra, { token: newToken(), online: false });
  Object.assign(keep, { token, noPhone: false, online: true });
  wearFace(keep, face);
  for (const [conn, g] of guests) if (g.token === token) tell(conn, { type: 'seat', token, name: keep.name });
  update();
  return true;
}

// Someone back on another tab or phone, while the old one sits asleep: let go of the old one so the name is free.
function freeSeat(name) {
  const who = room.players.find(p => sameName(p.name, name));
  for (const [conn, g] of guests) if (who && g.token === who.token && Date.now() - g.heard > BEAT + 1500) { dropGuest(conn); conn.close(); }
}

function dropGuest(conn) {
  const guest = guests.get(conn);
  if (!guest || !room) return;
  guests.delete(conn);
  const player = room.players.find(p => p.token === guest.token);
  if (player) { player.online = false; update(); }
}

const viewFor = player => {
  const v = Game.view(room, player), face = Object.fromEntries(room.players.map(p => [p.id, p.face]));
  return { ...v, dir: room.dir || 1, players: v.players.map(p => ({ ...p, face: face[p.id] })) };
};
// Save the game on this phone, then send everyone the new state.
function update() {
  dressAll();
  remember(viewFor(room.players.find(p => p.id === room.host)), room);
  for (const [conn, guest] of guests) {
    if (guest.who) { askWho(conn); continue; }
    const player = room.players.find(p => p.token === guest.token);
    if (player) { const view = viewFor(player); tell(conn, { type: 'state', state: APP.pack ? APP.pack(view, guest) : view }); }
    else { tell(conn, { type: 'gone' }); guests.delete(conn); setTimeout(() => conn.close(), 500); }
  }
  show(viewFor(room.players.find(p => p.id === room.host)));
}

// --- Guest ---
function joinGame(code, hello, name) {
  disconnect();
  room = null;
  joining = { code, hello, name };
  setStatus('Connecting…');
  // A first-time join gives up with a message. Someone with a seat keeps trying.
  if (hello.type === 'join') joinTimer = setTimeout(() => {
    home(code);
    showError("Can't reach that game. Check the code, that the host's page is open, and that you're on the same Wi-Fi.");
  }, GIVE_UP);
  dial();
}

// Joined by scanning: the phones are already connected, so just say who this is.
function joinByScan(conn, code, name) {
  const token = store.get(APP.key + '-' + code);
  home(code); room = null;
  joining = { code, name, hello: token ? { type: 'resume', token } : { type: 'join', name, pick: true } };
  link = conn; heard = Date.now();
  conn.ondata = msg => { if (link === conn) fromHost(msg); };
  conn.onclose = () => { if (link === conn) { link = null; dial(); } };
  conn.send({ ...joining.hello, face: myFace() });
}

function dial() {
  clearTimeout(retryTimer);
  if (!joining) return;
  const old = peer; link = null; peer = null; old?.destroy();
  const mine = peer = new Peer(PEER_OPTIONS);
  const retry = () => {
    if (peer !== mine) return;
    link = null;
    setStatus(seat ? noNet ? 'Lost the host’s phone.' : 'Lost the host’s phone. Trying again…' : 'Connecting…');
    clearTimeout(retryTimer); retryTimer = setTimeout(dial, RETRY);
  };
  mine.on('error', err => { if (peer === mine && noServer(err)) setNet(false); retry(); });
  mine.on('open', () => {
    if (peer !== mine) return;
    setNet(true);
    const conn = mine.connect(peerName(joining.code), { reliable: true });
    retryTimer = setTimeout(retry, SILENCE);
    conn.on('open', () => {
      if (peer !== mine) return;
      clearTimeout(retryTimer);
      link = conn; heard = Date.now();
      conn.send({ ...joining.hello, face: myFace() });
    });
    conn.on('data', msg => { if (peer === mine) fromHost(msg); });
    conn.on('close', retry);
    conn.on('error', retry);
  });
}

function fromHost(msg) {
  heard = Date.now();
  if (msg.type === 'seat') {
    clearTimeout(joinTimer); $('whoDialog').close();
    if (joining.name) joining.name = msg.name;
    seat = { code: joining.code, token: msg.token };
    joining.hello = { type: 'resume', token: msg.token };
    store.set(APP.key + '-' + seat.code, seat.token);
    store.set(APP.key + '-last', { saved: Date.now(), code: seat.code, name: msg.name });
    history.replaceState(null, '', '#' + seat.code);
  } else if (msg.type === 'who') { clearTimeout(joinTimer); setStatus(''); drawWho(msg.players); }
  else if (msg.type === 'state') { setStatus(''); show(msg.state); }
  else if (msg.type === 'error') {
    if (!seat) home(joining.code);
    showError(msg.text);
  } else if (msg.type === 'gone' && !seat && joining.name) {
    // The host took this seat out of the game. Join again under the same name.
    store.del(APP.key + '-' + joining.code);
    joining.hello = { type: 'join', name: joining.name, pick: true }; joining.name = null;
    link.send({ ...joining.hello, face: myFace() });
  } else if (msg.type === 'gone') {
    const code = joining.code;
    store.del(APP.key + '-' + code); home(code);
    showError("You're not in that game anymore. Tap Join game to get back in.");
  }
}

setInterval(() => {
  const now = Date.now();
  if (room) for (const [conn, guest] of guests) {
    // A scanned phone can't call back, so a quiet one is kept until its connection really ends.
    if (conn.qr) {
      const late = now - guest.heard > SILENCE, p = room.players.find(q => q.token === guest.token);
      if (late !== !!guest.late) { guest.late = late; if (p) { p.online = !late; update(); } }
      tell(conn, { type: 'beat' }); continue;
    }
    if (now - guest.heard > SILENCE) { dropGuest(conn); conn.close(); } else tell(conn, { type: 'beat' });
  } else if (link?.qr) {
    const late = now - heard > SILENCE;
    if (late !== !!link.late) { link.late = late; setStatus(late ? 'Lost the host’s phone.' : ''); }
    tell(link, { type: 'beat' });
  } else if (link) {
    if (now - heard > SILENCE) dial(); else tell(link, { type: 'beat' });
  }
}, BEAT);

// --- Both ---
function act(name, body) {
  if (room) {
    try { Game.act(room, room.players.find(p => p.id === room.host), name, body); update(); return true; }
    catch (err) { showError(err instanceof Game.GameError ? err.message : 'Something went wrong.'); }
  } else if (link?.open) link.send({ type: 'act', name, body });
  else showError('Not connected to the host yet.');
}

function show(next) { state = next; APP.onState?.(next); render(); }

function home(code) {
  disconnect();
  seat = null; state = null; room = null; editing = false; closeForms(); setStatus('');
  for (const id of ['bar', 'lobby', 'game', 'table', 'history']) $(id).hidden = true;
  $('home').hidden = false; APP.onHome?.();
  const unfinished = savedGame();
  $('resume').hidden = !unfinished;
  if (unfinished) $('resume').textContent = `Resume your game (${unfinished.code})`;
  $('openHistory').hidden = !pastGames().some(inHistory);
  const last = lastSeat();
  $('rejoin').hidden = !last;
  if (last) $('rejoin').textContent = `Rejoin ${last.code} as ${last.name}`;
  if (code) $('joinCode').value = code;
}

function lastSeat() {
  const last = store.get(APP.key + '-last'), token = last && store.get(APP.key + '-' + last.code);
  return token && Date.now() - last.saved < 24 * 3600 * 1000 ? { code: last.code, name: last.name, token } : null;
}

// ---- Games saved on this phone. ----
// The host's game in progress is always saved, so it can be resumed. Final scores stay only if someone taps Save.
const KEEP = 30;
const pastGames = () => { const g = store.get(APP.key + '-games'); return Array.isArray(g) ? g : []; };
const isKept = id => pastGames().some(g => g.id === id && g.kept);
const inHistory = g => g.kept || (g.room && g.phase !== 'lobby' && g.phase !== 'over');

function remember(view, fullGame, keep = false) {
  const entry = {
    id: view.gameId, saved: Date.now(), code: view.code, title: view.title, low: view.low, cash: view.opts?.cash, phase: view.phase, progress: view.progress,
    // Team games save a line for each team.
    players: (view.sides || view.players).map(p => ({ name: p.name, score: p.score, won: !!p.won, me: !!p.id && p.id === view.me })), count: view.players.length, room: fullGame,
    kept: view.phase === 'over' && (keep || isKept(view.gameId)),
  };
  const older = pastGames().filter(g => g.id !== entry.id && inHistory(g));
  if (store.set(APP.key + '-games', [entry, ...older].slice(0, KEEP))) return;
  // This phone is out of room, so keep the current game and only the scores of older ones.
  store.set(APP.key + '-games', [entry, ...older.filter(g => g.kept).map(g => ({ ...g, room: null }))].slice(0, KEEP));
}

// The host's most recent unfinished game, or the one with this code.
function savedGame(code) {
  const games = pastGames().filter(g => g.room);
  if (code) return games.find(g => g.code === code)?.room;
  return games.find(g => g.phase !== 'over' && Date.now() - g.saved < 24 * 3600 * 1000)?.room;
}

function drawHistory() {
  const games = pastGames().filter(inHistory);
  $('pastList').replaceChildren(...games.map(g => {
    const over = g.phase === 'over', low = g.low ?? APP.low, ranked = [...g.players].sort((a, b) => low ? (b.won || 0) - (a.won || 0) || a.score - b.score : b.score - a.score);
    const winners = ranked.filter(p => low ? p.won : p.score === ranked[0].score).map(p => p.name);
    const box = el('details', null, 'past'), head = el('summary', (g.title ? `${g.title}: ` : '') + (over ? `${winners.join(' and ')} ${winners.length > 1 ? 'tied' : 'won'}` : `${g.title ? 'unfinished' : 'Unfinished'}${g.progress ? `${g.title ? ', ' : ': '}${g.progress}` : ''}`));
    const when = new Date(g.saved).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    head.append(el('small', `${when}, ${g.count || g.players.length} players${g.room ? ', you hosted' : ''}`));
    const body = el('div'), scores = el('ol'), buttons = el('div', null, 'row');
    for (const p of ranked) {
      const li = el('li');
      li.append(el('span', p.name + (p.me ? ' (you)' : '')), el('b', g.cash && p.score ? `$${p.score.toLocaleString('en-US')}k` : p.score.toLocaleString()));
      scores.append(li);
    }
    if (!over) {
      const go = el('button', 'Resume', 'gold');
      go.onclick = () => hostGame(g.room);
      buttons.append(go);
    }
    const del = el('button', 'Delete');
    let sure = false;
    del.onclick = () => {
      if (!sure) { sure = true; del.textContent = 'Tap again to delete'; setTimeout(() => { sure = false; del.textContent = 'Delete'; }, 3000); return; }
      store.set(APP.key + '-games', pastGames().filter(x => x.id !== g.id));
      drawHistory();
    };
    buttons.append(del);
    body.append(scores, buttons); box.append(head, body);
    return box;
  }));
  if (!games.length) $('pastList').append(el('p', 'No past games on this phone.'));
}

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const list = names => names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and ');
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);

// Someone the host can act for: no phone, or a phone that has dropped off.
const canActFor = (s, p) => s.host === s.me && p.id !== s.me && (p.noPhone || !p.online);
const nameOf = (s, p) => p.id === s.me ? 'You' : p.name;

function editButtons(li, s, p, i, count) {
  if (APP.ordered) for (const up of [true, false]) {
    const b = el('button', up ? '↑' : '↓', 'x move');
    b.setAttribute('aria-label', `Move ${p.name} ${up ? 'up' : 'down'}`);
    b.dataset.move = p.id; b.dataset.up = up ? 1 : '';
    b.disabled = i === (up ? 0 : count - 1);
    li.append(b);
  }
  if (p.id !== s.me && (s.phase === 'lobby' || !p.online || p.noPhone)) {
    const sure = removing === p.id, x = el('button', sure ? 'Remove?' : '✕', sure ? 'x sure' : 'x');
    x.setAttribute('aria-label', 'Remove ' + p.name);
    x.dataset.remove = p.id;
    li.append(x);
  } else li.append(el('span', null, 'x'));
}

function closeForms() { for (const d of document.querySelectorAll('dialog[open]')) d.close(); }

// Names are never cut off: shrink a long one until it fits on a line, then let it wrap.
// Whether text is wider than its box, to a fraction of a pixel. scrollWidth rounds, which let names split.
const spills = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width > e.getBoundingClientRect().width + .05; };
function fitNames() {
  for (const n of document.querySelectorAll('#players .n')) {
    n.style.whiteSpace = 'nowrap'; n.style.fontSize = '';
    for (let size = 16; spills(n) && size >= 11; size--) n.style.fontSize = size + 'px';
    n.style.whiteSpace = '';
  }
}
addEventListener('resize', fitNames);

let invited = '';
const inviteUrl = code => location.origin + location.pathname + '#' + code;
function drawInvite(code) {
  if (invited === code) return;
  invited = code;
  // Let the address wrap after a dot or slash, not in the middle of a word.
  $('addr').replaceChildren(...(location.host + location.pathname).replace(/\/$/, '').split(/(?<=[./])/).flatMap(part => [part, el('wbr')]));
  const qr = qrcode(0, 'M');
  qr.addData(inviteUrl(code)); qr.make();
  $('qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 12, scalable: true });
}

// A titled section list for the Rules screen.
function ruleWriter() {
  const out = [];
  return {
    out,
    title: text => out.push(el('h2', text)),
    para: text => out.push(el('p', text)),
    points: rows => { const ul = el('ul'); ul.append(...rows.filter(Boolean).map(([name, text]) => { const li = el('li'); li.append(el('b', name + ': '), text); return li; })); out.push(ul); },
    worth: (name, value) => { const row = el('div', null, 'worth'); row.append(el('span', name), el('b', value)); out.push(row); },
  };
}

// The parts of the screen every game shares. Returns false when there's nothing more to draw.
// ---- Pause ----
// Games with a clock say `paused` and how much time is `left`. Anyone can pause, and anyone can start it again.
function drawPause(s) {
  if (!$('paused')) {
    const box = el('div'), go = el('button', 'Resume', 'gold'), b = el('button', 'Pause', 'link');
    box.id = 'paused'; box.innerHTML = '<svg viewBox="0 0 24 24" width="84" height="84" fill="currentColor" aria-hidden="true"><rect x="5" y="3" width="5" height="18" rx="1.5"/><rect x="14" y="3" width="5" height="18" rx="1.5"/></svg>';
    go.type = b.type = 'button'; b.id = 'pauseGame'; box.append(el('h2', 'Paused'), el('p'), go); $('game').prepend(box);
    go.onclick = () => act('pause', { on: false }); b.onclick = () => act('pause', { on: true });
    $('edit').before(b);
  }
  const left = Math.ceil((s.left || 0) / 1000);
  $('game').classList.toggle('paused', !!s.paused);
  $('paused').querySelector('p').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`;
  $('pauseGame').hidden = editing || s.paused !== false || s.left == null;
}

function drawShell(s, { title, sub = '', undo, rules = true, sheet = false }) {
  const host = s.host === s.me, lobby = s.phase === 'lobby', over = s.phase === 'over';
  if (!host || over) editing = false;
  $('home').hidden = $('history').hidden = true; $('table').hidden = false; $('bar').hidden = false;
  $('lobby').hidden = !lobby || editing; $('game').hidden = lobby || editing;
  $('editHint').hidden = $('done').hidden = !editing;
  drawEditing(s);
  drawFaces(s);
  $('edit').hidden = !host || editing || over;
  // No second heading when the title already says it.
  $('listTitle').hidden = editing || $('listTitle').textContent === title;
  $('undo').hidden = editing || !undo || !!s.paused;
  drawPause(s);
  $('openRules').hidden = editing || !rules; $('openSheet').hidden = editing || !sheet;
  $('title').textContent = editing ? APP.ordered ? 'Seats' : 'Players' : lobby ? 'New game' : title;
  if (sub && !editing && !lobby) $('title').append(el('small', sub));
  $('leave').setAttribute('aria-label', editing ? 'Done' : 'Leave game');
  $('gameCode').hidden = lobby || editing;
  $('gameCode').lastElementChild.textContent = s.code;
  $('endButtons').hidden = !over;
  $('again').hidden = !host;
  const kept = over && isKept(s.gameId);
  $('save').disabled = kept; $('save').textContent = kept ? 'Saved ✓' : 'Save scores';
  fitNames();
  const alone = host && noNet;
  $('invite').hidden = $('share').hidden = alone; if (alone) $('gameCode').hidden = true;
  if (lobby) {
    $('code').textContent = s.code;
    drawInvite(s.code);
    $('start').hidden = !host; $('lobbyWait').hidden = host; $('openSetup').hidden = !host;
    $('setupLine').textContent = APP.describe(s.opts);
    $('start').disabled = s.players.length < APP.least;
  }
  return !lobby && !editing;
}

// ---- Score sheets ----
// A grid with a column for each player or team. Totals sit right under the names, the leader's total is
// gold, and your own column is shaded all the way down.
// It tries the roomiest layout first: names level, then shorter notes, then names sideways, and with too many
// people for one row, half of them go underneath. A cell's `short` is its note for when space runs out.
// Returns whether it used the short notes.
const ROOM = 5;                               // the least space between two columns, in pixels
function sheetGrid(corner, heads, rows) {
  const table = $('sheetTable');
  const layout = (parts, short, side) => {
    const size = Math.ceil(heads.length / parts), out = [];
    for (let from = 0; from < heads.length; from += size) {
      const some = heads.slice(from, from + size), spare = size - some.length;
      const pad = tr => { for (let k = 0; k < spare; k++) tr.append(el('td')); return tr; };
      const line = (label, cells, cls) => {
        const tr = el('tr', null, cls); tr.append(el('th', label));
        cells.forEach((c, i) => {
          const td = el('td', null, `${some[i].me ? 'me ' : ''}${c.mark || ''}`), sub = short ? c.short ?? c.sub : c.sub;
          td.append(el('span', c.text, 'v')); if (sub) td.append(el('small', sub)); tr.append(td);
        });
        return pad(tr);
      };
      const names = el('tr', null, from ? 'names more' : 'names'); names.append(el('th', corner));
      for (const h of some) { const th = el('th', null, h.me ? 'me' : ''); th.append(el('span', h.name)); names.append(th); }
      out.push(pad(names), line('Total', some.map(h => ({ text: h.total, mark: h.lead ? 'lead' : '' })), 'total'), ...rows.map((r, n) => {
        let tr;
        if (r.cells) tr = line(r.label, r.cells.slice(from, from + size), r.cls);
        else { const th = el('th', r.label); th.colSpan = size + 1; tr = el('tr', null, 'section'); tr.append(th); }
        tr.dataset.row = n; return tr;
      }));
      out.at(-1).classList.add('end');
    }
    table.className = `grid${size > 6 ? ' tight' : ''}${side ? ' side' : ''}`;
    table.replaceChildren(...out);
    // Names and totals shrink a little if they must.
    const fits = (name, sizes, trs, room) => sizes.some(px => { table.style.setProperty(name, px + 'px'); return roomy(trs, room); });
    const all = [...table.rows], is = c => all.filter(tr => tr.classList.contains(c));
    return [fits('--total', [20, 18, 16, 14, 13, 12], is('total'), ROOM * 2), side || fits('--name', [15, 14, 13, 12], is('names')), roomy(all.filter(tr => !/names|total/.test(tr.className)))].every(Boolean);
  };
  for (const parts of [1, 2, 3]) for (const [short, side] of [[false, false], [true, false], [true, true]]) if (layout(parts, short, side)) return short;
  return true;
}
// Whether every word on these rows keeps its distance from the ones beside it.
function roomy(trs, room = ROOM) {
  const range = document.createRange();
  return trs.every(tr => {
    let last = null;
    return [...tr.cells].every(cell => {
      const words = cell.childElementCount ? [...cell.querySelectorAll('*')].filter(e => !e.childElementCount) : [cell];
      const boxes = words.flatMap(e => { range.selectNodeContents(e); return [...range.getClientRects()]; }).filter(b => b.width); if (!boxes.length) return true;
      const left = Math.min(...boxes.map(b => b.left)), right = Math.max(...boxes.map(b => b.right)), own = cell.getBoundingClientRect();
      const clear = left >= own.left - .5 && right <= own.right + .5 && (last === null || left - last >= room);
      last = right; return clear;
    });
  });
}
addEventListener('resize', () => { if ($('sheet')?.open) drawSheet(); });
// Cards above the grid, for games where a ranking says more than a table.
function sheetCards(items, title) {
  let ul = $('sheetCards');
  if (!ul) { ul = el('ul', null, 'ladder'); ul.id = 'sheetCards'; $('sheetTable').before(ul); }
  ul.replaceChildren(...items);
  if (title && !$('sheetHead')) { const h = el('h2', title); h.id = 'sheetHead'; $('sheetTable').before(h); }
}

// ---- Adding people and connecting their phones ----
const ICONS = {
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 12h8"/>',
  save: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
  phone: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>',
  person: '<circle cx="10" cy="8" r="4"/><path d="M3 20a7 7 0 0 1 14 0M19 8v6M16 11h6"/>',
  back: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  grip: '<path d="M5 9h14M5 15h14"/>',
};
const icon = (name, size = 24) => { const s = el('span', null, 'icon'); s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`; return s; };
const plusRow = (id, name, text) => { const b = el('button', null, 'cta'); b.type = 'button'; b.id = id; b.append(icon(name), el('span', text), el('b', '+')); return b; };
function newDialog(id, title) {
  const d = el('dialog'), bar = el('div', null, 'bar'), x = el('button', '✕'), h = el('h1', title), body = el('div');
  d.id = id; h.id = id + 'Title'; body.id = id + 'Body'; d.setAttribute('aria-labelledby', h.id);
  x.setAttribute('aria-label', 'Close'); x.onclick = () => d.close();
  bar.append(x, h); d.append(bar, body); document.body.insertBefore(d, $('err'));
  return d;
}
let adding = false, linkSeat = null, linkPhone = null, chosen = null, holding = null, seatsLate = false;

// The home screen's footer, the same in every game. APP.note is a game's own line, such as who it isn't affiliated with.
function drawFooter() {
  const line = (...x) => { const p = el('p'); p.append(...x); return p; }, link = (text, to) => { const a = el('a', text); a.href = to; return a; };
  const coffee = link('Buy me a coffee', 'https://buymeacoffee.com/astrobytes'), legal = el('nav');
  coffee.className = 'coffee'; coffee.target = '_blank'; coffee.rel = 'noopener noreferrer';
  coffee.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M8 3v2.5M12.5 3v2.5"/></svg>');
  legal.setAttribute('aria-label', 'Legal'); legal.append(link('Terms and Conditions', 'terms.html'), link('Privacy Policy', 'privacy.html'));
  document.querySelector('#home footer').replaceChildren(coffee, line('Made by Astrobytes'), ...(APP.note ? [line(APP.note)] : []), line('© 2026 Astrobytes. All rights reserved.'), line(`Version ${VERSION}`), legal);
}

// Saving for offline is up to each person. Game Night's page does the saving, and it saves every game at once.
const KIT = new URL('../', document.currentScript.src).href;
function drawOffline() {
  let saved = 0; try { saved = Number(localStorage.getItem('astrobytes-saved')) || 0; } catch { /* private browsing */ }
  const more = document.querySelector('#home .more'), inApp = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (saved || inApp) more.href = KIT;
  if (!saved && !inApp && 'serviceWorker' in navigator) {
    const a = el('a', null, 'link'), t = el('span', null, 'withIcon'); a.id = 'saveOffline'; a.href = KIT + '#save';
    t.append(icon('save'), 'Save for offline'); a.append(t); more.before(a);
  }
  // Keep a saved copy up to date, at most once an hour.
  if (saved && navigator.onLine && Date.now() - saved > 3600e3) {
    const js = el('script'); js.src = KIT + 'v1/offline.js'; js.onload = () => Offline.save().catch(() => {}); document.head.append(js);
  }
}

function buildShared() {
  drawFooter(); drawOffline();
  const version = el('p', `Version ${VERSION}`, 'tip'); version.id = 'helpVersion'; $('help').append(version);
  const phone = plusRow('addPhone', 'scan', 'Add a phone'), scan = el('div'), go = el('button', null, 'gold'); go.type = 'button';
  phone.hidden = true; phone.onclick = () => withScan(s => s.addPhone()); $('addForm').before(phone);
  scan.id = 'scanJoin'; go.append(icon('scan'), "Scan the host's phone"); go.onclick = () => withScan(s => s.join());
  scan.append(el('label', 'Join a game'), go); $('joinForm').after(scan); drawNoNet(); checkNet();
  const row = el('div', null, 'nameRow'), mine = el('button', null, 'myFace'); mine.type = 'button'; mine.id = 'myFace';
  $('name').before(row); row.append(mine, $('name')); mine.onclick = () => pickFace(null);
  newDialog('faceDialog', 'Pick your avatar'); drawMyFace();
  const connect = plusRow('connect', 'phone', 'Connect a phone'), add = plusRow('addRow', 'person', 'Add a player'), box = el('div');
  $('addForm').before(connect, add);
  connect.onclick = () => { linkSeat = linkPhone = null; $('connectDialog').dataset.qr = ''; openPanel('connectDialog'); drawConnect(); };
  add.onclick = () => { adding = true; render(); $('addName').focus(); };
  newDialog('connectDialog', 'Connect a phone');
  // Closing this question without an answer goes back to the home screen.
  newDialog('whoDialog', 'Which one is you?').querySelector('.bar button').onclick = () => home(joining?.code);
  $('whoDialog').oncancel = () => home(joining?.code);
  if (!APP.ordered) return;
  box.id = 'seats'; $('players').before(box); holdSeats(box);
  newDialog('seatsDialog', 'Seats');
  const see = el('button', 'Seats', 'link'); see.id = 'openSeats'; $('edit').after(see);
  see.onclick = () => { openPanel('seatsDialog'); drawSeats($('seatsDialogBody'), state, false); };
}

// Asked when someone joins and the host has already added people by hand.
function drawWho(players) {
  const key = players.map(p => p.id + p.name).join(), send = extra => {
    joining.hello = { type: 'join', name: joining.hello.name, pick: true, ...extra };
    $('whoDialog').close(); setStatus('Connecting…');
    if (link?.open) link.send({ ...joining.hello, face: myFace() }); else dial();
  };
  if ($('whoDialog').open && $('whoDialog').dataset.key === key) return;
  $('whoDialog').dataset.key = key;
  const tiles = el('div', null, 'tiles'), fresh = el('button', "I'm new here", 'gold goBig');
  for (const p of players) { const b = el('button', p.name); b.onclick = () => send({ as: p.id }); tiles.append(b); }
  fresh.onclick = () => send({ fresh: true });
  $('whoDialogBody').replaceChildren(el('p', 'Did the host already add you?', 'mid'), tiles, fresh);
  openPanel('whoDialog');
}

const freeSeats = s => s.players.filter(p => p.id !== s.me && isFree(p)), usedPhones = s => s.players.filter(p => p.id !== s.me && !isFree(p));
function drawConnect() {
  const s = state, seats = freeSeats(s), phones = usedPhones(s), out = [];
  if (!seats.length) return $('connectDialog').close();
  const find = (from, id) => from.find(p => p.id === id) || (from.length === 1 ? from[0] : null), to = find(seats, linkSeat), by = find(phones, linkPhone);
  const pick = (from, on, set) => { const d = el('div', null, 'tiles'); for (const p of from) { const b = el('button', p.name); b.setAttribute('aria-pressed', p === on); b.onclick = () => { set(p.id); drawConnect(); }; d.append(b); } return d; };
  out.push(el('h2', 'Who is it for?'), pick(seats, to, id => { linkSeat = id; }), el('h2', 'Which phone is theirs?'));
  if (phones.length) {
    const go = el('button', to && by ? `Connect ${by.name} to ${to.name}` : 'Connect', 'gold goBig');
    go.disabled = !to || !by;
    go.onclick = () => { if (connectPhone(to.id, by.id)) { $('connectDialog').close(); showError(`${to.name} is on their own phone now.`); } };
    out.push(pick(phones, by, id => { linkPhone = id; }), go);
    if (to && by) out.push(el('p', `${to.name} keeps the spot${s.phase === 'lobby' ? '' : ' and score'}.${!isCopy(to, room.players.find(p => p.id === by.id) || by) ? ` ${by.name}'s seat stays open.` : by.score ? ` ${by.name}'s own score goes away.` : ''}`, 'tip'));
  } else out.push(el('p', 'Have them scan this and pick their name.'));
  if (noNet) { /* no server, so the invite can't work */ } else if ($('connectDialog').dataset.qr || !phones.length) {
    const box = el('div', null, 'scan'), qr = qrcode(0, 'M');
    qr.addData(inviteUrl(s.code)); qr.make(); box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 12, scalable: true });
    out.push(box, el('p', `Game code ${s.code}`, 'mid'));
  } else { const b = plusRow('showQr', 'phone', 'Show the QR code'); b.onclick = () => { $('connectDialog').dataset.qr = 1; drawConnect(); }; out.push(b); }
  $('connectDialogBody').replaceChildren(...out);
}

// The Players screen for the host, and the Seats screen for everyone else.
function drawEditing(s) {
  const canAdd = !APP.phonesOnly;
  $('addPhone').hidden = s.host !== s.me || !noNet || !(editing || s.phase === 'lobby');
  $(editing ? 'connect' : 'openSetup').before($('addPhone'));
  $('connect').hidden = !editing || s.host !== s.me || !freeSeats(s).length || (noNet && !usedPhones(s).length);
  $('addRow').hidden = !editing || !canAdd || adding; $('addForm').hidden = !editing || !canAdd || !adding;
  if ($('connectDialog').open) { if (editing) drawConnect(); else $('connectDialog').close(); }
  if (!APP.ordered) return;
  $('table').classList.toggle('seating', editing); $('seats').hidden = !editing;
  $('openSeats').hidden = s.host === s.me || s.players.length < 2;
  if (holding) seatsLate = true;                 // wait until they let go
  else if (editing) drawSeats($('seats'), s, true);
  if ($('seatsDialog').open) drawSeats($('seatsDialogBody'), s, false);
}

// For APP.turn: the next person around, and whose deal it is.
const seatAfter = (s, id, ok = () => true) => { const i = s.players.findIndex(p => p.id === id), n = s.players.length; for (let k = 1; k < n; k++) { const p = s.players[(i + k) % n]; if (ok(p)) return p.id; } return null; };
const dealing = s => s.phase !== 'over' && s.dealer ? { now: s.dealer, next: seatAfter(s, s.dealer), label: 'Dealing' } : null;

// ---- Seats: who goes after who, as a circle or a list ----
const CROWD = 10;                             // past this a circle's names would run into each other
const seatShape = n => n > CROWD ? 'List' : store.get(APP.key + '-seats') || 'Circle';

function drawSeats(box, s, edit) {
  const n = s.players.length, shape = seatShape(n), turn = s.phase !== 'lobby' && APP.turn?.(s) || null, out = [];
  if (chosen && !s.players.some(p => p.id === chosen)) chosen = null;
  if (n <= CROWD) {
    const seg = el('div', null, 'shape');
    for (const name of ['Circle', 'List']) { const b = el('button', name); b.type = 'button'; b.setAttribute('aria-pressed', name === shape); b.onclick = () => { store.set(APP.key + '-seats', name); drawSeats(box, s, edit); }; seg.append(b); }
    out.push(seg);
  }
  const picked = edit && s.players.find(p => p.id === chosen), hint = text => el('p', text, 'tip');
  const cls = p => `${p.id === s.me ? ' me' : ''}${turn?.now === p.id ? ' now' : turn?.next === p.id ? ' next' : ''}${edit && p.id === chosen ? ' picked' : ''}`;
  const seat = (p, i, kind) => { const d = el(edit ? 'button' : 'div', null, kind + cls(p)); if (edit) { d.type = 'button'; d.dataset.seat = p.id; d.dataset.at = i; d.setAttribute('aria-pressed', p.id === chosen); } if (kind === 'seat') { const f = avatar(p.face); f.append(el('b', i + 1)); d.append(f); } else d.append(el('b', i + 1), avatar(p.face)); d.append(el('span', nameOf(s, p), 'nm')); return d; };
  const nextName = turn && s.players.find(p => p.id === turn.next), line = turn && nextName ? `${nextName.id === s.me ? 'You are' : `${nextName.name} is`} next` : '';
  const plane = el('div', null, shape === 'Circle' ? `ring${n > 8 ? ' full' : ''}` : 'chain'); plane.dataset.shape = shape;
  if (shape === 'Circle') {
    const table = el('div', null, 'disc');
    if (turn) { const now = s.players.find(p => p.id === turn.now); table.append(el('small', turn.label), el('strong', now ? nameOf(s, now) : ''), el('small', line)); }
    if (n > 2 && (edit || !turn)) {
      const a = el(edit ? 'button' : 'span', null, 'turnway'); if (edit) { a.type = 'button'; a.setAttribute('aria-label', 'Go the other way around'); a.onclick = flipSeats; }
      a.innerHTML = `<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${s.dir < 0 ? ' style="transform:scaleX(-1)"' : ''}><path d="M86 54A36 36 0 1 1 50 18"/><path transform="rotate(-10 50 18)" d="M38 6l12 12-12 12"/></svg>`;
      table.append(a);
    }
    if (table.childElementCount > 1) table.classList.add('both');
    plane.append(table, ...s.players.map((p, i) => seat(p, i, 'seat')));
  } else {
    plane.append(...s.players.map((p, i) => { const d = seat(p, i, 'link-row'), tag = turn?.now === p.id ? turn.label : turn?.next === p.id ? 'Next' : ''; if (tag) d.append(el('em', tag)); if (edit) d.append(icon('grip')); return d; }));
    if (n > CROWD) plane.classList.add('long');
  }
  out.push(plane);
  if (shape === 'List' && n > 1) { const b = el('p', null, 'loop'); b.append(icon('back', 22), el('span', `Then back to ${s.players[0].id === s.me ? 'you' : s.players[0].name}`)); out.push(b); }
  if (picked) {
    out.push(hint(`Tap who to swap with ${picked.id === s.me ? 'you' : picked.name}`));
    if (picked.id === s.me || picked.noPhone) { const b = plusRow('seatFace', 'person', 'Change avatar'); b.replaceChild(avatar(picked.face, 'mini'), b.firstChild); b.onclick = () => pickFace(picked.id); out.push(b); }
    if (picked.id !== s.me && (s.phase === 'lobby' || !picked.online || picked.noPhone)) {
      const x = el('button', removing === picked.id ? 'Tap again to remove' : `Remove ${picked.name}`, 'cta take'); x.type = 'button';
      x.onclick = () => { clearTimeout(removeTimer); if (s.phase === 'lobby' || removing === picked.id) { removing = chosen = null; act('remove', { id: picked.id }); return; } removing = picked.id; render(); removeTimer = setTimeout(() => { removing = null; render(); }, 3000); };
      out.push(x);
    }
  } else if (edit && n > 1) out.push(hint(shape === 'List' ? 'Drag to change the order' : 'Drag people to their seats'));
  if (APP.seatNote && n > 1) out.push(hint(APP.seatNote));
  if (edit && n < 2) out.push(hint('People show up here as they join.'));
  box.replaceChildren(...out);
  placeSeats(plane, s);
}

// Put everyone around the circle with this phone's owner at the bottom, like looking down at the table.
function placeSeats(plane, s) {
  if (plane.dataset.shape !== 'Circle') { for (const x of plane.querySelectorAll('.nm')) shrink(x, 17); return; }
  const n = s.players.length, W = plane.clientWidth, full = n > 8, w = Math.min(92, W / 3.4), rx = W / 2 - w / 2 + 2, ry = full ? 172 : 140, mine = Math.max(0, s.players.findIndex(p => p.id === s.me)), top = 34;
  const table = plane.querySelector('.disc'), size = Math.min(rx, ry) * 2 - (full ? 98 : 112);
  plane.style.height = ry * 2 + 80 + 'px';
  Object.assign(table.style, { width: size + 'px', height: size + 'px', left: (W - size) / 2 + 'px', top: top + ry - size / 2 + 'px' });
  plane.querySelectorAll('.seat').forEach((d, i) => {
    const a = Math.PI / 2 + (i - mine) * (s.dir || 1) * 2 * Math.PI / n;
    d.style.width = w + 'px'; d.style.left = W / 2 + rx * Math.cos(a) + 'px'; d.style.top = top + ry + ry * Math.sin(a) + 'px';
    shrink(d.querySelector('.nm'), 15);
  });
  const name = table.querySelector('strong'); if (name) shrink(name, 30, 14);
}
function shrink(e, from, least = 11) {
  e.style.whiteSpace = 'nowrap';
  for (let z = from; z >= least; z--) { e.style.fontSize = z + 'px'; if (!spills(e)) break; }
  if (spills(e)) e.style.fontSize = Math.max(least, from - 3) + 'px';
  e.style.whiteSpace = '';
}

// ---- Avatars. Each one belongs to one person per game, and the host's phone keeps track. ----
const faceIds = () => Object.keys(window.AVATARS || {});
const anyFace = from => from[Math.floor(Math.random() * from.length)];
// The one this phone's owner likes, shared by every game.
function myFace() {
  let f = store.get('astrobytes-face');
  if (!window.AVATARS?.[f] && faceIds().length) store.set('astrobytes-face', f = anyFace(faceIds()));
  return f;
}
function wearFace(player, face) {
  if (!faceIds().includes(face) || room.players.some(p => p !== player && p.face === face)) return false;
  player.face = face;
  return true;
}
// Anyone without an avatar, or sharing one, gets a random free one.
function dressAll() {
  const used = new Set();
  for (const p of room.players) { if (p.face && !used.has(p.face)) used.add(p.face); else p.face = null; }
  for (const p of room.players) if (!p.face) { p.face = anyFace(faceIds().filter(f => !used.has(f))) || null; if (p.face) used.add(p.face); }
}
function avatar(id, cls = '') {
  const e = el('span', null, `face ${cls}`), a = window.AVATARS?.[id];
  if (a) { e.style.background = a[1]; e.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true">${a[2]}</svg>`; }
  return e;
}
function drawMyFace() {
  if (!$('myFace')) return;
  const f = myFace(), pen = el('span', null, 'pen');
  pen.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l1-5L16 4l4 4L9 19z"/></svg>';
  $('myFace').replaceChildren(avatar(f), pen); $('myFace').setAttribute('aria-label', `Change your avatar${window.AVATARS?.[f] ? `, now ${window.AVATARS[f][0]}` : ''}`);
}
// Your own avatar can be tapped to change it, and the host can tap one for someone without a phone.
function drawFaces(s) {
  for (const e of document.querySelectorAll('#table [data-face],#game [data-face]')) {
    const ids = e.dataset.face.split(','), tile = e.classList.contains('p');
    const faces = ids.map(id => s.players.find(p => p.id === id)).filter(Boolean).map(p => {
      const f = avatar(p.face, tile ? '' : 'mini');
      if (p.id === s.me || (s.host === s.me && p.noPhone)) {
        f.classList.add('mine'); f.setAttribute('role', 'button'); f.tabIndex = 0; f.setAttribute('aria-label', p.id === s.me ? 'Change your avatar' : `Change ${p.name}'s avatar`);
        f.onclick = x => { x.stopPropagation(); x.preventDefault(); pickFace(p.id); };
        f.onkeydown = x => { if (x.key === 'Enter' || x.key === ' ') f.onclick(x); };
      }
      return f;
    });
    (e.querySelector(':scope>.top') || e).prepend(...faces);
    if (!tile) continue;
    // Where a long name would be split in the middle of a word, the avatar moves down beside the note.
    const n = e.querySelector('.n'), note = e.querySelector('.who small');
    n.style.overflowWrap = 'normal'; n.style.fontSize = '13px';
    // First the score moves down to make room, then the avatar.
    const score = e.querySelector(':scope>b');
    if (note && score && e.querySelector(':scope>button') && spills(n)) note.prepend(score, ' ');
    n.style.fontSize = '11px';
    if (spills(n)) { faces[0].classList.add('mini'); if (note) note.prepend(faces[0]); else faces[0].remove(); }
    n.style.overflowWrap = n.style.fontSize = '';
  }
  if ($('faceDialog').open) drawAvatars();
}
let dressing = null;                          // whose avatar is being picked, or null on the home screen
function pickFace(id) { dressing = id; openPanel('faceDialog'); drawAvatars(); }
function drawAvatars() {
  const s = dressing && state, who = s && s.players.find(p => p.id === dressing), me = !who || who.id === s.me, now = who ? who.face : myFace();
  if (dressing && !who) return $('faceDialog').close();
  $('faceDialogTitle').textContent = me ? 'Pick your avatar' : 'Pick an avatar';
  const grid = el('div', null, 'faces');
  for (const f of faceIds()) {
    const b = el('button'), owner = s && s.players.find(p => p.face === f && p !== who), name = window.AVATARS[f][0];
    b.type = 'button'; b.append(avatar(f)); b.setAttribute('aria-pressed', f === now); b.disabled = !!owner; b.setAttribute('aria-label', owner ? `${name}, taken by ${owner.name}` : name);
    b.onclick = () => {
      if (me) { store.set('astrobytes-face', f); drawMyFace(); }
      $('faceDialog').close();
      if (!who) return;
      if (room) { wearFace(room.players.find(p => p.id === who.id), f); update(); } else if (link?.open) link.send({ type: 'face', face: f }); else showError('Not connected to the host yet.');
    };
    grid.append(b);
  }
  $('faceDialogBody').replaceChildren(...(me ? [] : [el('p', `For ${who.name}`, 'mid')]), grid, ...(s && s.players.length > 1 ? [el('p', 'Faded ones are taken', 'tip')] : []));
}

// Every game already has a one-step move, so longer moves are made of those.
function shiftSeats(work) {
  const host = room.players.find(p => p.id === room.host), at = id => room.players.findIndex(p => p.id === id);
  const to = (id, i) => { while (at(id) !== i) Game.act(room, host, 'move', { id, up: at(id) > i }); };
  try { work(to, at, host); } catch (err) { showError(err instanceof Game.GameError ? err.message : 'Something went wrong.'); }
  update();
}
const swapSeats = (a, b) => shiftSeats((to, at) => { const i = at(a), j = at(b); if (i < j) { to(a, j); to(b, i); } else { to(b, i); to(a, j); } });
const moveSeat = (id, i) => shiftSeats(to => to(id, i));
// Going the other way keeps everyone in the same chair, with the same person first and the same dealer.
const flipSeats = () => shiftSeats((to, at, host) => {
  const last = room.players.length - 1, dealer = APP.dealBy && Game.view(room, host).dealer;
  for (let i = 1; i < last; i++) to(room.players[last].id, i);
  room.dir = -(room.dir || 1);
  if (dealer) Game.act(room, host, APP.dealBy, { id: dealer });
});

// Drag someone to a new seat, or tap one person and then another.
function holdSeats(box) {
  const tap = id => { if (chosen && chosen !== id) { const a = chosen; chosen = null; swapSeats(a, id); } else { chosen = chosen === id ? null : id; removing = null; render(); } };
  const finish = () => { const h = holding; holding = null; if (h) { h.d.classList.remove('held'); h.d.style.translate = ''; } if (seatsLate) { seatsLate = false; render(); } return h; };
  box.addEventListener('pointerdown', e => {
    const d = e.target.closest('[data-seat]'); if (!d || holding || e.button) return;
    if (d.closest('.long') && !e.target.closest('.icon')) return;      // a long list scrolls, so only its handles drag
    holding = { d, id: d.dataset.seat, from: Number(d.dataset.at), x: e.clientX, y: e.clientY + scrollY, moved: false, pointer: e.pointerId };
    d.setPointerCapture(e.pointerId);
  });
  box.addEventListener('pointermove', e => {
    const h = holding; if (!h || e.pointerId !== h.pointer) return;
    const dx = e.clientX - h.x, dy = e.clientY + scrollY - h.y;
    if (!h.moved && Math.hypot(dx, dy) < 8) return;
    h.moved = true; h.d.classList.add('held'); h.d.style.translate = `${h.d.closest('.chain') ? 0 : dx}px ${dy}px`;
    if (e.clientY > innerHeight - 70) scrollBy(0, 8); else if (e.clientY < 70) scrollBy(0, -8);
    h.to = seatUnder(h, e.clientX, e.clientY);
    for (const o of box.querySelectorAll('[data-seat]')) o.classList.toggle('target', Number(o.dataset.at) === h.to && o !== h.d);
  });
  box.addEventListener('pointerup', e => {
    if (!holding || e.pointerId !== holding.pointer) return;
    const chain = !!holding.d.closest('.chain'), other = holding.to != null && box.querySelector(`[data-at="${holding.to}"]`)?.dataset.seat, h = finish();
    if (!h.moved) return;
    skipClick = Date.now();
    for (const o of box.querySelectorAll('.target')) o.classList.remove('target');
    if (h.to == null || h.to === h.from) return;
    chosen = null; if (chain) moveSeat(h.id, h.to); else swapSeats(h.id, other);
  });
  box.addEventListener('pointercancel', finish);
  let skipClick = 0;
  box.addEventListener('click', e => { const d = e.target.closest('[data-seat]'); if (d && Date.now() - skipClick > 60) tap(d.dataset.seat); });
  // The seat nearest the finger, going by where each one sits when it isn't being dragged.
  function seatUnder(h, x, y) {
    const all = [...box.querySelectorAll('[data-seat]')], chain = !!h.d.closest('.chain'), base = box.querySelector('.ring,.chain').getBoundingClientRect();
    const spots = all.map(o => chain ? { x, y: base.top + o.offsetTop + o.offsetHeight / 2 } : { x: base.left + o.offsetLeft, y: base.top + o.offsetTop });
    const far = spots.map(q => Math.hypot(q.x - x, q.y - y)), best = far.indexOf(Math.min(...far));
    return chain || far[best] < 70 ? best : null;
  }
}
addEventListener('resize', () => { if (state && !holding && APP.ordered && (editing || $('seatsDialog')?.open)) render(); });

const myName = () => { const n = $('name').value.trim(); if (n) store.set(APP.key + '-name', n); return n; };
$('joinForm').onsubmit = e => {
  e.preventDefault();
  const name = myName(), code = $('joinCode').value.trim().toUpperCase();
  if (!name) return showError('Enter your name first.');
  if (!/^[A-Z]{4}$/.test(code)) return showError('Enter the 4-letter code from the host.');
  // Typing the name and code you already had puts you back in your own seat.
  const last = lastSeat();
  const mine = last && last.code === code && last.name.toLowerCase() === name.toLowerCase();
  joinGame(code, mine ? { type: 'resume', token: last.token } : { type: 'join', name, pick: true }, name);
};
$('createForm').onsubmit = e => {
  e.preventDefault();
  const name = myName();
  if (!name) return showError('Enter your name first.');
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear saved games
  hostGame(Game.create(name));
};
$('rejoin').onclick = () => { const last = lastSeat(); if (last) joinGame(last.code, { type: 'resume', token: last.token }, last.name); };
$('reconnect').onclick = () => {
  if (room) openHostPeer();
  else if (noNet) withScan(s => s.join());
  else if (joining) { setStatus('Connecting…'); dial(); }
};
$('openHistory').onclick = () => { drawHistory(); $('home').hidden = true; $('history').hidden = false; scrollTo(0, 0); };
$('closeHistory').onclick = () => home();
$('resume').onclick = () => hostGame(savedGame());
async function shareInvite() {
  const url = seat ? inviteUrl(seat.code) : location.origin + location.pathname;
  const text = [APP.invite, '1. Get on the same Wi-Fi as the host.', '2. Open the link below.',
    seat ? `3. Type your name and tap Join game. The code is ${seat.code}.` : '3. Type your name and the 4-letter code from the host, then tap Join game.',
    '4. If your phone asks about local network access, tap Allow.',
    '5. ' + APP.lastStep].join('\n');
  try {
    if (navigator.share) await navigator.share({ title: APP.name, text, url });
    else { await navigator.clipboard.writeText(text + '\n' + url); $('help').close(); showError('Joining steps copied. Paste them in a message.'); }
  } catch (e) { if (e.name !== 'AbortError') { $('help').close(); showError('Send people this link: ' + url); } }
}
$('share').onclick = $('shareSteps').onclick = shareInvite;
$('start').onclick = () => act('start');
$('again').onclick = () => act('again');
$('save').onclick = () => { remember(state, room, true); render(); if (!isKept(state.gameId)) showError("This browser wouldn't save it. Private browsing can block saving."); };
$('addForm').onsubmit = e => {
  e.preventDefault();
  if (!$('addName').value.trim()) return showError('Enter their name first.');
  if (act('add', { name: $('addName').value })) $('addName').value = '';
};
$('edit').onclick = () => { editing = true; adding = false; chosen = null; render(); scrollTo(0, 0); };
$('done').onclick = () => { editing = false; render(); scrollTo(0, 0); };
$('players').onclick = e => {
  const { move, up, enter } = e.target.dataset;
  if (enter) { APP.enterFor(enter); return; }
  if (move) {
    act('move', { id: move, up: !!up });
    // The list was redrawn, so keep keyboard focus on the same arrow.
    [...$('players').querySelectorAll('.move')].find(b => b.dataset.move === move && b.dataset.up === up)?.focus({ preventScroll: true });
    return;
  }
  const id = e.target.dataset.remove;
  if (!id) return;
  clearTimeout(removeTimer);
  // Once the game has started, removing someone loses their score, so ask for a second tap.
  if (state.phase === 'lobby' || removing === id) { removing = null; act('remove', { id }); return; }
  removing = id; render();
  removeTimer = setTimeout(() => { removing = null; render(); }, 3000);
};
for (const b of document.querySelectorAll('.openHelp')) b.onclick = () => { $('help').showModal(); $('help').scrollTop = 0; };
let leaveTap = 0;
$('leave').onclick = () => {
  if (editing) return $('done').onclick();
  // The host leaving pauses the game for everyone, so ask for a second tap.
  if (room && state.phase !== 'lobby' && state.phase !== 'over' && Date.now() - leaveTap > 3500) {
    leaveTap = Date.now();
    return showError('Tap ✕ again to leave. The game pauses for everyone until you resume.');
  }
  leaveTap = 0; $('err').hidden = true;
  const code = seat.code;
  history.replaceState(null, '', location.pathname); home(code);
};

// Every full-screen panel closes with its own ✕.
for (const d of document.querySelectorAll('dialog')) d.querySelector('.bar button').onclick = () => d.close();
const openPanel = id => { if (!$(id).open) $(id).showModal(); $(id).scrollTop = 0; };

// Outline the selected button only for people using a keyboard, not after a tap.
const tapping = on => document.documentElement.classList.toggle('tapping', on);
document.addEventListener('pointerdown', () => tapping(true), true);
document.addEventListener('keydown', () => tapping(false), true);

let lock = null;
async function keepAwake() { try { lock = await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('click', () => { if (seat && (!lock || lock.released)) keepAwake(); });
// Phones drop the connection when locked, so check it on return.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (room) checkHost(); else if (joining && !link?.open) dial();
  if (seat) keepAwake();
});

function openFromLink() {
  const code = location.hash.slice(1).toUpperCase(), saved = savedGame(code);
  if (seat && seat.code === code) return;
  if (!/^[A-Z]{4}$/.test(code)) return home();
  const token = store.get(APP.key + '-' + code);
  if (saved) hostGame(saved);
  else if (token) { home(code); joinGame(code, { type: 'resume', token }); }
  else home(code);
}
// Call once the game's own code has loaded.
for (const change of ['online', 'offline']) addEventListener(change, () => { netMisses = 0; if (!navigator.onLine) setNet(false); else if (room) checkHost(); else checkNet(); if (room) setStatus(''); });

function boot() {
  buildShared();
  $('name').value = store.get(APP.key + '-name') || '';
  addEventListener('hashchange', openFromLink);
  openFromLink();
}
