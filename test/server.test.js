'use strict';
// Starts the real server against a stand-in Sarvam API, so no key or network is needed.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
async function freePort() { const s = http.createServer(); const p = await listen(s); await new Promise(r => s.close(r)); return p; }

async function withServer(env, fn) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asha-'));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { SARVAM_API_KEY: '', LLM_API_KEY: '', SARVAM_LLM_MODEL: '', PORT: String(port), DATA_DIR: dir }, env), stdio: 'ignore' });
  const base = 'http://127.0.0.1:' + port;
  try {
    for (let i = 0; ; i++) {
      try { await fetch(base + '/api/health'); break; }
      catch (e) { if (i > 50) throw e; await new Promise(r => setTimeout(r, 100)); }
    }
    await fn(base);
  } finally { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const extract = base => fetch(base + '/api/extract', { method: 'POST', body: JSON.stringify({ text: 'BP 150 by 100' }) });

test('one Sarvam key sends extraction to Sarvam 105B', async () => {
  let seen;
  const mock = http.createServer((req, res) => {
    let b = ''; req.on('data', c => b += c); req.on('end', () => {
      seen = { url: req.url, key: req.headers['api-subscription-key'], body: JSON.parse(b) };
      res.end(JSON.stringify({ choices: [{ message: { content: 'Here it is:\n```json\n{"bpSys":150,"bpDia":100}\n```' } }] }));
    });
  });
  const mp = await listen(mock);
  try {
    await withServer({ SARVAM_API_KEY: 'test-key', SARVAM_BASE_URL: 'http://127.0.0.1:' + mp }, async base => {
      const c = await (await fetch(base + '/api/config')).json();
      assert.equal(c.llm, true); assert.equal(c.llmModel, 'sarvam-105b');
      assert.deepEqual(await (await extract(base)).json(), { bpSys: 150, bpDia: 100 });
    });
  } finally { mock.close(); }
  assert.equal(seen.url, '/v1/chat/completions');
  assert.equal(seen.key, 'test-key');
  assert.equal(seen.body.model, 'sarvam-105b');
  assert.equal(seen.body.reasoning_effort, null);
});

test('without keys the app still runs and extraction says key not set', async () => {
  await withServer({}, async base => {
    assert.equal((await (await fetch(base + '/api/config')).json()).llm, false);
    const r = await extract(base);
    assert.equal(r.status, 503); assert.equal((await r.json()).error, 'key not set');
  });
});
