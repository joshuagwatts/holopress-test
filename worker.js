// HoloPress WASM worker: fresh module instance per run (codec globals cache state)
let modPromise = null;
function loadMod() {
  if (!modPromise) {
    modPromise = fetch('holopress.wasm?v=7')
      .then(r => { if (!r.ok) throw new Error('wasm fetch ' + r.status); return r.arrayBuffer(); })
      .then(b => WebAssembly.compile(b));
  }
  return modPromise;
}
async function run(fn, input, args) {
  const mod = await loadMod();
  const inst = await WebAssembly.instantiate(mod, {});
  const e = inst.exports;
  const ptr = e.hp_alloc(input.length);
  if (!ptr) throw new Error('out of memory allocating input');
  new Uint8Array(e.memory.buffer).set(input, ptr);
  const t0 = performance.now();
  const len = e[fn](ptr, ...args);
  const ms = performance.now() - t0;
  if (len < 0) throw new Error(fn + ' failed');
  const out = new Uint8Array(e.memory.buffer).slice(e.hp_result_ptr(), e.hp_result_ptr() + len);
  return { out, ms, memMB: e.memory.buffer.byteLength / 1048576 };
}
onmessage = async (ev) => {
  const { id, kind, buf, w, h, fast } = ev.data;
  try {
    if (kind === 'encode') {
      const r = await run('hp_encode', new Uint8Array(buf), [w, h, fast ? 1 : 0]);
      postMessage({ id, ok: true, buf: r.out.buffer, ms: r.ms, memMB: r.memMB }, [r.out.buffer]);
    } else if (kind === 'decode') {
      const input = new Uint8Array(buf);
      const r = await run('hp_decode', input, [input.length]);
      postMessage({ id, ok: true, buf: r.out.buffer, ms: r.ms, memMB: r.memMB }, [r.out.buffer]);
    }
  } catch (err) {
    postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
