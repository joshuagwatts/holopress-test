const $ = id => document.getElementById(id);
function autoCap(){
  const mem = navigator.deviceMemory || 0, cores = navigator.hardwareConcurrency || 0;
  if ((mem && mem <= 2) || (cores && cores <= 2)) return 1024;
  const phone = matchMedia('(pointer:coarse)').matches && Math.min(screen.width, screen.height) < 768;
  return phone ? 2048 : 4096;
}
function getCap(){ const v = $('cap').value; return v === 'auto' ? autoCap() : parseInt(v, 10); }
function capNote(){
  const v = $('cap').value, cap = getCap();
  $('capnote').textContent = (v === 'auto' ? `Auto cap for this device: ${cap}px long edge. ` : cap ? `Cap: ${cap}px long edge. ` : 'No cap — full size. ')
    + (cap === 0 || cap >= 4096 ? 'Large images can take minutes and lots of memory in-browser.' : 'Bigger caps test more pixels but take longer.');
}
$('cap').addEventListener('change', capNote);
let fast = true, worker = null, msgId = 0, hpBlob = null, timer = null;

function fmt(n){ return n.toLocaleString('en-US') + ' B'; }
function pct(part, whole){ return whole ? (100*part/whole).toFixed(1) + '%' : '—'; }
function setStatus(html){ $('status').innerHTML = html; }

$('modeFast').onclick = () => { fast = true; $('modeFast').classList.add('on'); $('modeFull').classList.remove('on'); $('modeFast').setAttribute('aria-pressed','true'); $('modeFull').setAttribute('aria-pressed','false'); };
$('modeFull').onclick = () => { fast = false; $('modeFull').classList.add('on'); $('modeFast').classList.remove('on'); $('modeFull').setAttribute('aria-pressed','true'); $('modeFast').setAttribute('aria-pressed','false'); };

const drop = $('drop');
['dragover','dragenter'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.add('over'); }));
['dragleave','drop'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', ev => { const f = ev.dataTransfer.files[0]; if (f) handleFile(f); });
$('file').addEventListener('change', ev => { const f = ev.target.files[0]; if (f) handleFile(f); });
$('sample').onclick = async () => {
  setStatus('Loading cathedral art…'); $('panel').classList.add('show');
  try {
    const r = await fetch('sample.jpg?v=5');
    if (!r.ok) throw new Error('sample fetch ' + r.status);
    const b = await r.blob();
    handleFile(new File([b], 'cathedral-rose.jpg', { type: 'image/jpeg' }));
  } catch(e){ setStatus('<span class="fail">Sample failed to load: ' + e.message + '</span>'); }
};

function workerCall(kind, buf, w, h){
  return new Promise((resolve, reject) => {
    if (!worker) worker = new Worker('worker.js?v=5');
    const id = ++msgId;
    const onMsg = ev => {
      if (ev.data.id !== id) return;
      worker.removeEventListener('message', onMsg);
      ev.data.ok ? resolve(ev.data) : reject(new Error(ev.data.error));
    };
    worker.addEventListener('message', onMsg);
    worker.onerror = e => reject(new Error('worker error: ' + (e.message || 'crashed (maybe out of memory)')));
    worker.postMessage({ id, kind, buf, w, h, fast }, [buf]);
  });
}
$('cancel').onclick = () => {
  if (worker) { worker.terminate(); worker = null; }
  clearInterval(timer); $('cancel').disabled = true;
  setStatus('<span class="warn">Cancelled.</span> Pick an image to run again.');
};

async function sha256(buf){
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2,'0')).join('');
}
function barRow(label, cls, size, max, extra){
  const w = Math.max(0.4, 100*size/max);
  const hp = cls === 'b-hp';
  return `<div class="bar-row${hp?' hp':''}"><div class="bar-head"><span class="name">${label}${hp?'<span class="tag">exact</span>':''}</span><span class="sz">${fmt(size)}${extra?`<small>${extra}</small>`:''}</span></div>
  <div class="bar-track"><div class="bar ${cls}" style="width:${w}%"></div></div></div>`;
}

async function handleFile(file){
  hpBlob = null; $('dl').disabled = true; $('results').innerHTML = ''; $('panel').classList.add('show');
  setStatus('Decoding…');
  let bmp;
  try { bmp = await createImageBitmap(file); }
  catch(e){ setStatus('<span class="fail">Browser could not decode that file.</span>'); return; }
  const ow = bmp.width, oh = bmp.height;
  const CAP = getCap(); const scale = CAP ? Math.min(1, CAP / Math.max(ow, oh)) : 1;
  const w = Math.max(1, Math.round(ow*scale)), h = Math.max(1, Math.round(oh*scale));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  const rgba = ctx.getImageData(0,0,w,h).data;
  const preview = $('preview');
  preview.src = URL.createObjectURL(file); preview.alt = 'Preview of ' + file.name; preview.style.display = 'block'; const ph = $('placeholder'); if (ph) ph.style.display = 'none';
  $('meta').innerHTML =
    `${file.name} · ${ow}×${oh} · original file ${fmt(file.size)}` +
    (scale < 1 ? `<br><span class="warn">Downscaled to ${w}×${h} for this test (cap ${CAP}px). PNG/WebP/HoloPress below are all measured on the ${w}×${h} pixels.</span>`
               : `<br>Tested at full size ${w}×${h}.`);

  const raw = w*h*4;
  const pngBlob = await new Promise(r => c.toBlob(r, 'image/png'));
  const webpBlob = await new Promise(r => c.toBlob(r, 'image/webp', 1.0));
  const webpOk = webpBlob && webpBlob.type === 'image/webp';

  const t0 = Date.now();
  $('cancel').disabled = false;
  timer = setInterval(() => setStatus(`HoloPress ${fast?'fast':'full'} encoding ${w}×${h} in WebAssembly… ${((Date.now()-t0)/1000).toFixed(0)}s`), 250);
  let enc;
  try {
    const copy = rgba.buffer.slice(0);
    enc = await workerCall('encode', copy, w, h);
  } catch(e){
    clearInterval(timer); $('cancel').disabled = true;
    setStatus('<span class="fail">HoloPress encode failed: ' + e.message + '</span>');
    return;
  }
  clearInterval(timer);
  const hp = new Uint8Array(enc.buf);
  hpBlob = new Blob([hp], { type: 'application/octet-stream' });
  $('dl').disabled = false;

  setStatus('Encoded. Decoding back to verify…');
  let verify = '';
  try {
    const dec = await workerCall('decode', enc.buf.slice(0), w, h);
    const decBytes = new Uint8Array(dec.buf);
    const [h1, h2] = await Promise.all([sha256(rgba.buffer.slice(0)), sha256(dec.buf)]);
    const exact = decBytes.length === rgba.length && h1 === h2;
    verify = exact
      ? `<span class="pass">Exact ✓</span> decoded pixels hash-identical (SHA-256 ${h1.slice(0,12)}…), decode ${(dec.ms/1000).toFixed(2)}s`
      : '<span class="fail">MISMATCH</span> decoded pixels differ — that is a bug, report it';
  } catch(e){ verify = '<span class="fail">Decode check failed: ' + e.message + '</span>'; }
  $('cancel').disabled = true;
  setStatus(verify);

  const sizes = [file.size, raw, pngBlob.size, hp.length];
  if (webpOk) sizes.push(webpBlob.size);
  const max = Math.max(...sizes);
  let html = '';
  html += barRow('Original file', 'b-orig', file.size, max, scale<1 ? 'full size' : '');
  html += barRow(`Raw RGBA pixels ${w}×${h}`, 'b-raw', raw, max);
  html += barRow('PNG (canvas)', 'b-png', pngBlob.size, max, `${pct(pngBlob.size,raw)} of raw`);
  if (webpOk) html += barRow('WebP (canvas q=1.0)', 'b-webp', webpBlob.size, max, `${pct(webpBlob.size,raw)} of raw`);
  else html += '<div class="bar-row"><div class="bar-head"><span>WebP</span><span class="sz">not supported by this browser\'s canvas</span></div></div>';
  html += barRow(`HoloPress exact (${fast?'fast':'full'}, WASM)`, 'b-hp', hp.length, max,
    `${pct(hp.length,raw)} of raw` +
    (webpOk ? ` · ${pct(hp.length,webpBlob.size)} of WebP` : '') +
    (scale===1 ? ` · ${pct(hp.length,file.size)} of original` : ''));
  html += `<div class="meta">HoloPress encode ${(enc.ms/1000).toFixed(2)}s · WASM memory ${enc.memMB.toFixed(0)} MB</div>`;
  $('results').innerHTML = html;
}
$('dl').onclick = () => {
  if (!hpBlob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(hpBlob); a.download = 'image.hp'; a.click();
};

capNote();
