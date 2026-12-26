// The Game Night page: the ten games, and saving them for offline.
"use strict";
const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const svg = (d, size = 24) => { const s = el('span', null, 'icon'); s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`; return s; };
const DOWN = '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>', SHARE = '<path d="M12 15V3M8 6.5L12 3l4 3.5M7 10H5v11h14V10h-2"/>', ADD = '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>', TICK = '<path d="M5 12.5l4.5 4.5L19 7.5"/>';
// On iPhones, a page only stays saved if it's on the Home Screen, and the Home Screen copy saves its own files.
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const saved = () => { try { return Number(localStorage.getItem('astrobytes-saved')) || 0; } catch { return 0; } };
let busy = false, errTimer;
function showError(text) { clearTimeout(errTimer); $('err').textContent = text; $('err').hidden = false; errTimer = setTimeout(() => { $('err').hidden = true; }, 5000); }

async function save() {
  if (busy) return;
  busy = true; draw();
  try { await Offline.save(); }
  catch (err) { if (!saved()) showError(err.message === 'unsupported' ? "This browser can't save games. Try Safari or Chrome." : "Couldn't save. Check your internet and try again."); }
  busy = false; draw();
}
function draw() {
  const done = saved() && !busy, row = $('open');
  row.hidden = false; row.replaceChildren(svg(done ? TICK : DOWN), el('span', busy ? 'Saving…' : done ? 'Saved for offline' : 'Save for offline'), ...(done || busy ? [] : [el('b', '+')]));
  const out = [el('p', 'Play all ten games with no signal.', 'lead')];
  if (done) {
    const ok = el('div', null, 'saved'), off = el('button', 'Remove from this phone', 'cta take'); ok.append(svg(TICK, 30), el('span', 'Saved'));
    off.onclick = async () => { await Offline.remove(); draw(); };
    out.push(ok, off);
  } else if (apple && !installed) {
    const ol = el('ol', null, 'steps');
    [[SHARE, 'Tap Share', 'It may be under the ••• button'], [ADD, 'Tap Add to Home Screen'], [DOWN, 'Open Game Night once', 'Do this while you have internet']].forEach(([d, text, note], i) => { const li = el('li'), t = el('span', text); if (note) t.append(el('small', note)); li.append(el('b', i + 1), svg(d), t); ol.append(li); });
    out.push(ol);
  } else { const b = el('button', busy ? 'Saving…' : 'Save all ten games', 'gold goBig'); b.disabled = busy; b.onclick = save; out.push(b); }
  $('body').replaceChildren(...out);
}
const openSave = () => { if (location.hash === '#save' && !$('save').open) { $('save').showModal(); } };
$('open').onclick = () => { $('save').showModal(); };
$('close').onclick = () => $('save').close();
$('save').onclose = () => { if (location.hash) history.replaceState(null, '', location.pathname); };
addEventListener('hashchange', openSave);
draw(); openSave();
// Someone who added this to their Home Screen wants it saved. Saved copies are brought up to date once an hour.
if (navigator.onLine && (saved() ? Date.now() - saved() > 3600e3 : installed)) save();
