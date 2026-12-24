'use strict';
/* sync.js: copies the store to a private GitHub repo and back. Optional: without it the app works on one device.

   One JSON file per month. A sync reads the files that changed, merges them into the store, then writes back the files
   that have local changes. GitHub accepts a write only with the id (sha) of the version we just read. If another device
   wrote first it answers 409, and we read, merge and try again. So no device can overwrite another one's changes. */

const createSync = store => {
  const API = 'https://api.github.com', REPO = 'life-tracker-data', DIR = 'data', FORMAT = 4; // raise FORMAT when the app learns a new kind of entry
  const status = { state: 'off', text: '' }, watchers = [];
  let busy = false, again = false, timer = 0;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const show = (state, text = '') => { status.state = state; status.text = text; watchers.forEach(f => f(status)); };

  async function call(cfg, path, { raw, ...opt } = {}) {
    const r = await fetch(API + path, { ...opt, cache: 'no-store', signal: AbortSignal.timeout(30000),
      headers: { Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', Authorization: 'Bearer ' + cfg.token } });
    if (!r.ok) throw Object.assign(new Error('GitHub answered ' + r.status), { status: r.status, limited: r.headers.get('x-ratelimit-remaining') === '0' || r.headers.has('retry-after') });
    return raw ? r.text() : r.json();
  }
  const base64 = text => { const b = new TextEncoder().encode(text); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); };

  async function exchange(cfg) {
    const dir = `/repos/${cfg.owner}/${cfg.repo}/contents/${DIR}`, remote = {};
    const found = await call(cfg, dir).catch(e => { if (e.status === 404) return []; throw e; }); // 404: nothing synced yet
    const shas = Object.fromEntries(found.filter(f => f.name.endsWith('.json')).map(f => [f.name.slice(0, -5), f.sha]));
    for (const name in cfg.shas) if (!shas[name]) { delete cfg.shas[name]; await store.resend(name); } // the file was deleted there: send it again
    for (const name in shas) {
      if (shas[name] === cfg.shas[name]) continue;
      remote[name] = await call(cfg, `${dir}/${name}.json`, { raw: true });
      let cells;
      try { cells = Object.entries(JSON.parse(remote[name])); } catch { throw Object.assign(new Error('not JSON'), { damaged: name }); }
      await store.merge(cells.map(([k, c]) => [k, c?.[0], c?.[1]]));
      cfg.shas[name] = shas[name];
    }
    for (const name of store.dirtyFiles()) {
      const { text, sent } = store.file(name);
      if (text !== remote[name]) {
        const r = await call(cfg, `${dir}/${name}.json`, { method: 'PUT', body: JSON.stringify({ message: `Sync ${name}: ${sent.length} changed`, content: base64(text), sha: shas[name] }) });
        cfg.shas[name] = r.content.sha;
      }
      await store.markSent(sent);
    }
    cfg.at = Date.now();
    await store.setMeta('sync', cfg);
  }

  const noNetwork = e => e.name === 'TimeoutError' || (e instanceof TypeError && /fetch|network|load failed/i.test(e.message));
  const reason = e =>
    e.damaged ? `The file data/${e.damaged}.json on GitHub is damaged. Open its History there and restore an older version.`
    : e.status === 401 ? 'GitHub refused the token. It may have expired, so create a new one.'
    : e.status === 403 && !e.limited ? 'The token can read but not write. Set Contents to "Read and write".'
    : e.status === 404 ? 'GitHub can\'t find the data repo. Check that the token has access to it.'
    : e.status === 403 || e.status === 429 || e.status >= 500 ? 'GitHub is busy. Trying again later.'
    : 'Sync did not work. Trying again later.';

  async function run() {
    const cfg = store.meta.sync;
    if (!cfg) return show('off');
    if (busy) { again = true; return undefined; }
    if (navigator.onLine === false) return show('offline');
    busy = true; clearTimeout(timer); show('busy');
    try {
      for (let round = 1; ; round++) {
        try { await exchange(cfg); break; }
        catch (e) { if ((e.status !== 409 && e.status !== 422) || round > 5) throw e; await wait(200 * round + Math.random() * 300); } // another device was faster
      }
      show('ok');
    } catch (e) {
      if (noNetwork(e)) show('offline'); else show('error', reason(e));
      later(60000);
    } finally { busy = false; if (again) { again = false; later(1000); } }
    return undefined;
  }
  function later(ms) { clearTimeout(timer); timer = setTimeout(run, ms); timer.unref?.(); } // unref: only Node has it, so tests can end

  return {
    status, run, REPO,
    on: f => watchers.push(f),
    async start() {
      // An older version skipped entries it did not know, but marked their file as read. So after an update every file is read again.
      const cfg = store.meta.sync;
      if (cfg && cfg.format !== FORMAT) { cfg.shas = {}; cfg.format = FORMAT; await store.setMeta('sync', cfg); }
      store.on((rows, from) => { if (from === 'here' && store.meta.sync) { if (!busy) show(status.state === 'busy' ? 'ok' : status.state); later(20000); } }); // wait a little, so several edits become one commit
      addEventListener('online', () => later(500));
      addEventListener('offline', () => store.meta.sync && show('offline'));
      document.addEventListener('visibilitychange', () => { if (store.meta.sync && (document.hidden ? store.pending() : Date.now() - (store.meta.sync.at || 0) > 30000)) run(); });
      setInterval(() => { if (!document.hidden) run(); }, 5 * 60000);
      return run();
    },
    async connect(owner, token) {
      const cfg = { owner, repo: REPO, token, shas: {}, at: 0, format: FORMAT };
      let repo;
      try { repo = await call(cfg, `/repos/${owner}/${REPO}`); } catch (e) { throw new Error(noNetwork(e) ? 'No connection. Try again when you are online.' : reason(e)); }
      if (!repo.private) throw new Error(`${owner}/${REPO} is public, so anyone could read your entries. Make it private first.`);
      await store.setMeta('sync', cfg); await store.resend(); await run();
      if (status.state === 'error') { const text = status.text; await store.setMeta('sync', undefined); show('off'); throw new Error(text); }
    },
    async disconnect() { clearTimeout(timer); await store.setMeta('sync', undefined); show('off'); },
  };
};

if (typeof module !== 'undefined') module.exports = { createSync };
else window.Sync = createSync(window.Store);
