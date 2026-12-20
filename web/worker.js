/* Runs the Python battle engine (Base_classes/ + web_api.py) in Pyodide, off the main thread.
   Module worker: Pyodide 314 does not run in classic workers. Keep both version strings in sync. */
import { loadPyodide } from 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs';

const PYODIDE_VERSION = '314.0.8';
const PYODIDE_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const ROOT = new URL('../', self.location.href);   // repo root: web/ sits one level below it
const FS_ROOT = '/home/pyodide/wos';

let runJson = null;

function progress(pct, text) {
  postMessage({ type: 'progress', pct, text });
}

// The manifest is always revalidated; each engine file is fetched as `<path>?v=<content hash>`,
// so the browser cache can never hand back an old file next to new ones (see web/build_manifest.py).
async function fetchEngineFiles() {
  const res = await fetch(new URL('web/engine_files.json', ROOT), { cache: 'no-cache' });
  if (!res.ok) throw new Error(`engine_files.json: HTTP ${res.status}`);
  const hashes = (await res.json()).engine;
  const list = Object.keys(hashes);
  let done = 0;
  return Promise.all(list.map(async (path) => {
    const r = await fetch(new URL(`${path}?v=${hashes[path]}`, ROOT));
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    const text = await r.text();
    done += 1;
    postMessage({ type: 'files', done, total: list.length });
    return [path, text];
  }));
}

async function init() {
  const t0 = performance.now();
  progress(4, 'Python 런타임 내려받는 중…');
  const filesPromise = fetchEngineFiles();
  filesPromise.catch(() => {});   // reported below, after Pyodide has loaded
  const py = await loadPyodide({ indexURL: PYODIDE_URL });
  progress(80, '엔진 파일 설치 중…');
  const files = await filesPromise;
  for (const [path, text] of files) {
    const full = `${FS_ROOT}/${path}`;
    py.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
    py.FS.writeFile(full, text, { encoding: 'utf8' });
  }
  progress(92, '전투 엔진 불러오는 중…');
  py.runPython(`import sys\nsys.path.insert(0, ${JSON.stringify(FS_ROOT)})`);
  runJson = py.pyimport('web_api').run_json;
  const catalog = JSON.parse(runJson(JSON.stringify({ action: 'catalog' })));
  if (!catalog.ok) throw new Error(catalog.error);
  postMessage({
    type: 'ready',
    catalog: catalog.result,
    workerMs: Math.round(performance.now() - t0),
    python: py.runPython('import sys; sys.version.split()[0]'),
    pyodide: PYODIDE_VERSION,
  });
}

self.onmessage = (event) => {
  const { id, request } = event.data;
  if (!runJson) {
    postMessage({ type: 'result', id, response: { ok: false, error: '엔진이 아직 준비되지 않았습니다.' } });
    return;
  }
  const t0 = performance.now();
  const onProgress = (i, n) => postMessage({ type: 'run-progress', id, i, n });
  let response;
  try {
    response = JSON.parse(runJson(JSON.stringify(request), request.action === 'many' ? onProgress : undefined));
  } catch (err) {
    response = { ok: false, error: String(err && err.message || err) };
  }
  postMessage({ type: 'result', id, response, ms: Math.round(performance.now() - t0) });
};

init().catch((err) => {
  console.error('[wos-sim worker]', err);
  postMessage({ type: 'error', error: String(err && err.message || err) });
});
