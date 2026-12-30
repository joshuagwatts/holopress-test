const $ = id => document.getElementById(id);
const CAP = 1024;
let fast = true, worker = null, msgId = 0, hpBlob = null, timer = null;

function fmt(n){ return n.toLocaleString('en-US') + ' B'; }
function pct(part, whole){ return whole ? (100*part/whole).toFixed(1) + '%' : '—'; }
function setStatus(html){ $('status').innerHTML = html; }

$('modeFast').onclick = () => { fast = true; $('modeFast').classList.add('on'); $('modeFull').classList.remove('on'); };
$('modeFull').onclick = () => { fast = false; $('modeFull').classList.add('on'); $('modeFast').classList.remove('on'); };

const drop = $('drop');
['dragover','dragenter'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.add('over'); }));
['dragleave','drop'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', ev => { const f = ev.dataTransfer.files[0]; if (f) handleFile(f); });
$('file').addEventListener('change', ev => { const f = ev.target.files[0]; if (f) handleFile(f); });
$('sample').onclick = () => {
  const c = document.createElement('canvas'); c.width = 640; c.height = 480;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0,0,640,480);
  g.addColorStop(0,'#04202b'); g.addColorStop(.4,'#1e1b4b'); g.addColorStop(.75,'#3b0764'); g.addColorStop(1,'#052e16');
  x.fillStyle = g; x.fillRect(0,0,640,480);
  for (let i=0;i<26;i++){
    x.beginPath();
    x.strokeStyle = `hsl(${160+i*9} 90% ${45+i}%)`; x.lineWidth = 2;
    x.arc(320,240, 12+i*11, i*.35, i*.35+4.2); x.stroke();
  }
  x.fillStyle = 'rgba(234,179,8,.9)';
  x.beginPath(); x.arc(320,240,26,0,7); x.fill();
  c.toBlob(b => handleFile(new File([b],'sample.png',{type:'image/png'})), 'image/png');
};

function workerCall(kind, buf, w, h){
  return new Promise((resolve, reject) => {
    if (!worker) worker = new Worker('worker.js?v=1');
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
  return `<div class="bar-row"><div class="bar-head"><span>${label}</span><span class="sz">${fmt(size)}${extra||''}</span></div>
  <div class="bar-track"><div class="bar ${cls}" style="width:${w}%"></div></div></div>`;
}

async function handleFile(file){
  hpBlob = null; $('dl').disabled = true; $('results').innerHTML = '';
  setStatus('Decoding…');
  let bmp;
  try { bmp = await createImageBitmap(file); }
  catch(e){ setStatus('<span class="fail">Browser could not decode that file.</span>'); return; }
  const ow = bmp.width, oh = bmp.height;
  const scale = Math.min(1, CAP / Math.max(ow, oh));
  const w = Math.max(1, Math.round(ow*scale)), h = Math.max(1, Math.round(oh*scale));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  const rgba = ctx.getImageData(0,0,w,h).data;
  const preview = $('preview');
  preview.src = URL.createObjectURL(file); preview.style.display = 'block';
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
  html += barRow('Original file', 'b-orig', file.size, max, scale<1 ? ' (full size)' : '');
  html += barRow(`Raw RGBA pixels ${w}×${h}`, 'b-raw', raw, max);
  html += barRow('PNG (canvas)', 'b-png', pngBlob.size, max, ` · ${pct(pngBlob.size,raw)} of raw`);
  if (webpOk) html += barRow('WebP (canvas q=1.0)', 'b-webp', webpBlob.size, max, ` · ${pct(webpBlob.size,raw)} of raw`);
  else html += '<div class="bar-row"><div class="bar-head"><span>WebP</span><span class="sz">not supported by this browser\'s canvas</span></div></div>';
  html += barRow(`HoloPress exact (${fast?'fast':'full'}, WASM)`, 'b-hp', hp.length, max,
    ` · ${pct(hp.length,raw)} of raw` +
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
</script>
</body>
</html>
