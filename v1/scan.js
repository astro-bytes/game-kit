// Joining with no internet. Two phones on the same Wi-Fi or hotspot swap QR codes, which hold what they'd
// normally swap through PeerJS's server, and then talk directly. Loaded only when it's needed.
"use strict";
const Scan = (() => {
  const MARK = 'AB1', WAIT = 15000, PIECE = 15000;
  let camera = null, pending = null, looking = 0;

  // ---- The codes. Only the parts of the connection details that change are in them. ----
  const b64 = hex => btoa(String.fromCharCode(...hex.split(':').map(h => parseInt(h, 16)))).replace(/=+$/, '');
  const hex = b => [...atob(b)].map(c => c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(':');
  const find = (sdp, key) => sdp.match(new RegExp(`a=${key}:(.*)`))[1].trim();
  function pack(kind, sdp, extra) {
    const spots = [...sdp.matchAll(/a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gi)].map(m => [m[1], m[2]]);
    spots.sort((a, b) => a[0].includes(':') - b[0].includes(':'));       // plain addresses first
    return [MARK, kind, ...extra.map(encodeURIComponent), find(sdp, 'ice-ufrag'), find(sdp, 'ice-pwd'), b64(find(sdp, 'fingerprint').split(' ')[1]), spots.slice(0, 4).map(s => s.join('_')).join(',')].join('~');
  }
  function unpack(text) {
    const p = String(text).split('~');
    if (p[0] !== MARK || p.length < 6) return null;
    const [ufrag, pwd, print, spots] = p.slice(-4);
    if (!/^[\w+/]{4,256}$/.test(ufrag) || !/^[\w+/]{22,256}$/.test(pwd) || !/^[\w+/]{43}$/.test(print) || !/^[\w.:,-]*$/.test(spots)) return null;
    try { return { kind: p[1], extra: p.slice(2, -4).map(decodeURIComponent), ufrag, pwd, print, spots: spots.split(',').filter(Boolean).map(s => { const i = s.lastIndexOf('_'); return [s.slice(0, i), Number(s.slice(i + 1))]; }) }; } catch { return null; }
  }
  const sdpOf = (c, setup) => ['v=0', 'o=- 1 1 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${c.ufrag}`, `a=ice-pwd:${c.pwd}`, `a=fingerprint:sha-256 ${hex(c.print)}`, `a=setup:${setup}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144',
    ...(setup === 'active' ? c.spots.map(([ip, port], i) => `a=candidate:${i + 1} 1 udp ${2113937151 - i} ${ip} ${port} typ host`) : [])].join('\r\n') + '\r\n';

  // ---- A connection with the same shape as PeerJS's: open, send, close. ----
  function connection() {
    const pc = new RTCPeerConnection({ iceServers: [] }), ch = pc.createDataChannel('game', { negotiated: true, id: 0 });
    const conn = { qr: true, pc, open: false, ondata: null, onopen: null, onclose: null };
    let parts = [], shut = false;
    const over = () => { if (shut) return; shut = true; conn.open = false; try { pc.close(); } catch {} conn.onclose?.(); };
    ch.onopen = () => { conn.open = true; conn.onopen?.(); };
    ch.onclose = over;
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') over(); };
    ch.onmessage = e => {                                                // a long message comes in pieces, the last one marked "."
      parts.push(e.data.slice(1));
      if (e.data[0] !== '.') return;
      const text = parts.join(''); parts = [];
      let msg; try { msg = JSON.parse(text); } catch { return; }
      conn.ondata?.(msg);
    };
    conn.send = msg => { const t = JSON.stringify(msg); for (let i = 0; i < t.length || !i; i += PIECE) ch.send((i + PIECE >= t.length ? '.' : '-') + t.slice(i, i + PIECE)); };
    conn.close = over;
    return conn;
  }
  const gathered = pc => new Promise(done => {
    if (pc.iceGatheringState === 'complete') return done();
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') done(); });
    setTimeout(done, 3000);
  });

  // ---- The camera ----
  async function look(video, found) {
    const mine = ++looking;
    if (!window.jsQR) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = KIT + 'v1/jsqr.min.js'; s.onload = ok; s.onerror = () => no(new Error('missing')); document.head.append(s); });
    if (!camera?.active) camera = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 960 } } });
    if (mine !== looking) return;
    video.srcObject = camera; await video.play().catch(() => {});
    const canvas = document.createElement('canvas'), pen = canvas.getContext('2d', { willReadFrequently: true });
    const step = () => {
      if (mine !== looking || !video.isConnected) return;
      const w = video.videoWidth, h = video.videoHeight;
      if (w) {
        const side = Math.min(w, h), size = Math.min(side, 720);
        canvas.width = canvas.height = size; pen.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
        const hit = jsQR(pen.getImageData(0, 0, size, size).data, size, size, { inversionAttempts: 'dontInvert' });
        if (hit?.data && found(hit.data)) return;
      }
      setTimeout(step, 120);
    };
    step();
  }
  const rest = () => { looking++; camera?.getTracks().forEach(t => t.stop()); camera = null; };
  const cameraTrouble = err => err?.message === 'missing' ? 'Save the games for offline first, while you have internet.' : 'Allow the camera to scan. You can turn it on in your phone\'s settings.';

  // ---- Screens ----
  const drop = () => { if (pending && !pending.done && !pending.conn.open) pending.conn.close(); };   // a try that never connected
  const panel = () => $('scanDialog') || (() => { const d = newDialog('scanDialog', ''); d.onclose = () => { rest(); drop(); pending = null; }; return d; })();
  function screen(title, sub, ...parts) {
    panel(); $('scanDialogTitle').textContent = title; if (sub) $('scanDialogTitle').append(el('small', sub));
    $('scanDialogBody').replaceChildren(...parts); openPanel('scanDialog');
  }
  const picture = text => { const box = el('div', null, 'bigQr'), qr = qrcode(0, 'L'); qr.addData(text); qr.make(); box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 14, scalable: true }); return box; };
  const viewer = () => { const box = el('div', null, 'viewer'), v = el('video'); v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); box.append(v, ...[1, 2, 3, 4].map(n => el('i', null, 'k' + n))); box.video = v; return box; };
  const person = (face, name, note, cls = 'waitRow') => { const r = el('div', null, cls), t = el('span', name); t.append(el('small', note)); r.append(avatar(face, ''), t); return r; };
  const button = (text, go, cls = 'gold goBig') => { const b = el('button', text, cls); b.type = 'button'; b.onclick = go; return b; };

  // The host: show a code, scan theirs, and they're in.
  async function addPhone() {
    drop();
    const conn = connection(), mine = pending = { conn, done: false }, me = room.players.find(p => p.id === room.host);
    screen('Add a phone', 'Step 1 of 2', el('p', 'Have them scan this.', 'mid'));
    await conn.pc.setLocalDescription(await conn.pc.createOffer()); 
    if (pending !== mine) return;
    // Their phone waits to be reached, so this phone's address isn't needed.
    const code = pack('H', conn.pc.localDescription.sdp.replace(/a=candidate.*\r\n/g, ''), [APP.key, APP.name, room.code, me.name]);
    screen('Add a phone', 'Step 1 of 2', el('p', 'Have them scan this.', 'mid'), picture(code), button('Next: scan their phone', () => scanBack(mine)), el('p', 'Be on the same Wi-Fi or hotspot.', 'tip'));
  }
  function scanBack(mine) {
    const v = viewer(), note = el('p', 'Point at the code on their phone.', 'mid');
    screen('Scan their phone', 'Step 2 of 2', v, note);
    look(v.video, text => {
      const c = unpack(text);
      if (!c || c.kind !== 'G') { note.textContent = c ? 'Scan the code on their phone, not this one.' : 'Point at the code on their phone.'; return false; }
      if (c.extra[0] !== find(mine.conn.pc.localDescription.sdp, 'ice-ufrag')) { note.textContent = 'That code is from an earlier try. Have them scan again.'; return false; }
      finish(mine, c); return true;
    }).catch(err => { if (pending === mine) { showError(cameraTrouble(err)); addPhone(); } });
  }
  async function finish(mine, c) {
    const { conn } = mine;
    screen('Scan their phone', 'Step 2 of 2', el('p', 'Connecting…', 'mid'));
    conn.ondata = msg => { fromGuest(conn, msg); if (!mine.done && guests.get(conn)?.token) { mine.done = true; clearTimeout(timer); if (pending === mine) added(conn); } };
    conn.onclose = () => { dropGuest(conn); if (!mine.done && pending === mine) failed(); };
    const failed = () => { clearTimeout(timer); if (pending !== mine) return; pending = null; conn.close(); screen('Add a phone', '', el('p', "That didn't connect. Check that both phones are on the same Wi-Fi or hotspot.", 'mid'), button('Try again', addPhone)); };
    const timer = setTimeout(() => { if (!mine.done && !conn.open) failed(); }, WAIT);
    // Once connected, they may still be picking who they are.
    conn.onopen = () => { rest(); if (!mine.done && pending === mine) screen('Add a phone', '', el('p', 'Connected. They\'re picking a name.', 'mid'), button('Add another phone', () => { mine.done = true; addPhone(); }), button('Done', () => $('scanDialog').close(), 'cta take')); };
    try { await conn.pc.setRemoteDescription({ type: 'answer', sdp: sdpOf(c, 'active') }); } catch { failed(); }
  }
  function added(conn) {
    rest();
    const p = room.players.find(q => q.token === guests.get(conn)?.token), n = [...guests.values()].filter(g => g.token).length;
    if (!p) return;
    screen('Add a phone', '', person(p.face, `${p.name} is in`, `${plural(n, 'phone')} connected`, 'waitRow lit'), button('Add another phone', addPhone), button('Done', () => $('scanDialog').close(), 'cta take'));
  }

  // Everyone else: scan the host's phone, then show the answer.
  function join() {
    const name = myName() || lastSeat()?.name || '';
    if (!name) return showError('Enter your name first.');
    const v = viewer(), note = el('p', "Point at the code on the host's phone.", 'mid');
    screen('Scan to join', 'Step 1 of 2', v, note);
    look(v.video, text => {
      const c = unpack(text);
      if (!c || c.kind !== 'H') return false;
      if (c.extra[0] !== APP.key) { note.textContent = `That's a ${c.extra[1]} game. Open that one to join.`; return false; }
      answer(c, name); return true;
    }).catch(err => { $('scanDialog').close(); showError(cameraTrouble(err)); });
  }
  async function answer(c, name) {
    const conn = connection(), mine = pending = { conn, done: false }, [, , code, host] = c.extra;
    looking++;                                                           // stop looking, but keep the camera on: phones only share their real address while it is
    conn.onopen = () => {
      mine.done = true; rest(); $('scanDialog').close();
      joinByScan(conn, code, name);
    };
    conn.onclose = () => { if (!mine.done && pending === mine) { $('scanDialog').close(); showError("That didn't connect. Scan the host's phone again."); } };
    try {
      await conn.pc.setRemoteDescription({ type: 'offer', sdp: sdpOf(c, 'actpass') });
      await conn.pc.setLocalDescription(await conn.pc.createAnswer());
      await gathered(conn.pc);
    } catch { $('scanDialog').close(); return showError("That code didn't work. Have the host make a new one."); }
    if (pending !== mine) return;
    screen('Almost in', 'Step 2 of 2', el('p', `Show this to ${host}.`, 'mid'), picture(pack('G', conn.pc.localDescription.sdp, [c.ufrag])), person(myFace(), name, `Waiting for ${host} to scan`));
  }
  return { addPhone, join, pack, unpack };
})();
