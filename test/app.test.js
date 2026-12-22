'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.APP_SECRET = 'test-secret-for-unit-tests-only';
delete process.env.GEMINI_API_KEY;
const { createApp } = require('../src/app');
const U = require('../src/util');

let server, base, tmpDir, dbHandle;
before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'citenote-test-'));
  const { app, db, ready } = createApp({ dbPath: path.join(tmpDir, 'test.db') });
  dbHandle = db;
  await ready; // schema init completes before listening (as in server.js)
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await dbHandle.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const fn = async (p, opts = {}) => {
    const res = await fetch(base + p, { ...opts, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(opts.headers || {}) } });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data, headers: res.headers };
  };
  fn.cookie = () => cookie;
  return fn;
}
const post = body => ({ method: 'POST', body: JSON.stringify(body) });

test('chunking + retrieval finds the right passage', () => {
  const chunks = U.chunkText('Cats sleep for long hours every day. '.repeat(30) + '\n\nThe Amazon rainforest produces a large share of oxygen and hosts jaguars.');
  assert.ok(chunks.length >= 2);
  const hits = U.retrieve(chunks.map((t, i) => ({ chunk_id: String(i), text: t, source_id: 's', source_title: 'Doc' })), 'jaguars in the rainforest', 3);
  assert.ok(hits.length >= 1);
  assert.match(hits[0].text, /jaguars/);
});

test('SSRF: private/local URLs are blocked', async () => {
  await assert.rejects(() => U.assertPublicUrl('http://127.0.0.1/admin'), /Blocked/);
  await assert.rejects(() => U.assertPublicUrl('http://localhost:3000/'), /Blocked/);
  await assert.rejects(() => U.assertPublicUrl('http://192.168.1.1/'), /Blocked/);
  await assert.rejects(() => U.assertPublicUrl('http://[::1]/'), /Blocked/);
  await assert.rejects(() => U.assertPublicUrl('file:///etc/passwd'), /http/);
  assert.ok(U.isPrivateIP('10.0.0.5') && U.isPrivateIP('169.254.169.254') && !U.isPrivateIP('8.8.8.8'));
});

test('key encryption round-trips and ciphertext hides the key', () => {
  // Postgres SQL adaptation (no live PG needed): ? -> $n, literals untouched,
  // ON CONFLICT target preserved, COUNT(*) string coerced to number.
  const { toPostgresSql, normalizeRow } = require('../src/db');
  assert.equal(
    toPostgresSql("SELECT * FROM t WHERE a=? AND b='what?' AND c=?"),
    "SELECT * FROM t WHERE a=$1 AND b='what?' AND c=$2");
  assert.equal(
    toPostgresSql('INSERT INTO user_settings (user_id,gemini_key_enc,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET gemini_key_enc=excluded.gemini_key_enc'),
    'INSERT INTO user_settings (user_id,gemini_key_enc,updated_at) VALUES ($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET gemini_key_enc=excluded.gemini_key_enc');
  assert.equal(
    toPostgresSql('INSERT INTO chunks (id,text) VALUES (?,?),(?,?)'),
    'INSERT INTO chunks (id,text) VALUES ($1,$2),($3,$4)');
  assert.deepEqual(normalizeRow({ source_count: '3', title: 'x' }), { source_count: 3, title: 'x' });
  const enc = U.encryptSecret('AIza-FAKE-TEST-KEY-123456', 'some-secret');
  assert.ok(!enc.includes('FAKE-TEST-KEY'));
  assert.equal(U.decryptSecret(enc, 'some-secret'), 'AIza-FAKE-TEST-KEY-123456');
});

test('full flow: auth, notebook, source, cited source-search, studio, isolation', async () => {
  const a = client(), b = client();
  let r = await a('/api/auth/register', post({ email: 'a@test.dev', password: 'password123', name: 'A' }));
  assert.equal(r.status, 201);
  r = await b('/api/auth/register', post({ email: 'b@test.dev', password: 'password123', name: 'B' }));
  assert.equal(r.status, 201);

  r = await a('/api/notebooks', post({ title: 'Security notes' }));
  assert.equal(r.status, 201);
  const nbId = r.data.notebook.id;

  const text = 'Zero trust security means never trust and always verify every user and device. ' +
    'Network segmentation limits lateral movement after a breach. ' +
    'Multi-factor authentication greatly reduces account takeover risk.';
  r = await a(`/api/notebooks/${nbId}/sources/text`, post({ title: 'Zero Trust Basics', text }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.ok(r.data.source.chunks >= 1);

  // Chat without Gemini key -> honest source-search with citation to right passage
  r = await a(`/api/notebooks/${nbId}/chat`, post({ question: 'How does multi-factor authentication help?' }));
  assert.equal(r.status, 200);
  assert.equal(r.data.message.mode, 'source-search');
  assert.match(r.data.message.content, /Source search — Gemini not connected/);
  assert.ok(r.data.message.citations.length >= 1);
  assert.match(r.data.message.citations[0].passage, /Multi-factor authentication/);
  assert.equal(r.data.message.citations[0].sourceTitle, 'Zero Trust Basics');

  // Studio extractive note, labelled
  r = await a(`/api/notebooks/${nbId}/studio`, post({ kind: 'summary' }));
  assert.equal(r.status, 201);
  assert.equal(r.data.note.mode, 'extractive');
  assert.match(r.data.note.content, /Extractive, source-based/);
  const noteId = r.data.note.id;

  // Download .md
  const dl = await fetch(`${base}/api/notebooks/${nbId}/notes/${noteId}/download`, { headers: { Cookie: a.cookie() } });
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /\.md/);
  assert.match(await dl.text(), /Summary/);

  // Save a (fake) Gemini key: never returned anywhere
  r = await a('/api/settings/gemini-key', { method: 'PUT', body: JSON.stringify({ apiKey: 'AIza-FAKE-TEST-KEY-123456' }) });
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.data).includes('FAKE-TEST-KEY'));
  r = await a('/api/settings');
  assert.equal(r.data.hasUserKey, true);
  assert.ok(!JSON.stringify(r.data).includes('FAKE-TEST-KEY'));
  r = await a('/api/settings/gemini-key', { method: 'DELETE' });
  assert.equal(r.status, 200);

  // SSRF via API
  r = await a(`/api/notebooks/${nbId}/sources/url`, post({ url: 'http://127.0.0.1:9/secret' }));
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Blocked/);

  // Isolation: user B cannot see/touch A's notebook
  r = await b(`/api/notebooks/${nbId}`);
  assert.equal(r.status, 404);
  r = await b(`/api/notebooks/${nbId}/chat`, post({ question: 'hi' }));
  assert.equal(r.status, 404);
  r = await b('/api/notebooks');
  assert.equal(r.data.notebooks.length, 0);

  // Health reports DB type (sqlite here) without leaking any URL;
  // source_count is a number (COUNT(*) is a string on Postgres).
  r = await a('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.db, 'sqlite');
  assert.ok(!JSON.stringify(r.data).includes('postgres://'));
  r = await a('/api/notebooks');
  assert.equal(typeof r.data.notebooks[0].source_count, 'number');
  assert.equal(r.data.notebooks[0].source_count, 1);

  // Unauthenticated
  const c = client();
  r = await c('/api/notebooks');
  assert.equal(r.status, 401);
});

test('sharing permissions, flashcards/quiz shape, note-as-source, pptx/xlsx extraction', async () => {
  const JSZip = require('jszip');
  const X = require('../src/extract');
  // PPTX / XLSX extraction units
  const pptx = new JSZip();
  pptx.file('ppt/slides/slide1.xml', '<p:sld><a:t>Red Team Basics</a:t><a:t>Recon comes first</a:t></p:sld>');
  pptx.file('ppt/slides/slide2.xml', '<p:sld><a:t>Reporting findings clearly matters</a:t></p:sld>');
  const pptxText = await X.extractPptx(await pptx.generateAsync({ type: 'nodebuffer' }));
  assert.match(pptxText, /Red Team Basics/);
  const xlsx = new JSZip();
  xlsx.file('xl/sharedStrings.xml', '<sst><si><t>Port</t></si><si><t>Service</t></si><si><t>HTTPS</t></si></sst>');
  xlsx.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c><v>443</v></c><c t="s"><v>2</v></c></row></sheetData></worksheet>');
  const xlsxText = await X.extractXlsx(await xlsx.generateAsync({ type: 'nodebuffer' }));
  assert.match(xlsxText, /443, HTTPS/);

  const owner = client(), viewer = client(), stranger = client();
  await owner('/api/auth/register', post({ email: 'owner@test.dev', password: 'password123' }));
  await viewer('/api/auth/register', post({ email: 'viewer@test.dev', password: 'password123' }));
  await stranger('/api/auth/register', post({ email: 'stranger@test.dev', password: 'password123' }));
  let r = await owner('/api/notebooks', post({ title: 'Shared NB', collection: 'Work' }));
  const nb = r.data.notebook.id;
  const text = 'In 1969 Apollo 11 landed on the Moon with Neil Armstrong and Buzz Aldrin. ' +
    'The Saturn V rocket carried the crew into space. Mission control in Houston guided the landing carefully.';
  r = await owner(`/api/notebooks/${nb}/sources/text`, post({ title: 'Apollo', text }));
  assert.equal(r.status, 201);

  // flashcards + quiz shape (extractive, no key)
  r = await owner(`/api/notebooks/${nb}/studio`, post({ kind: 'flashcards' }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.ok(Array.isArray(r.data.note.data.cards) && r.data.note.data.cards.length >= 1);
  assert.ok(r.data.note.data.cards[0].front && r.data.note.data.cards[0].back);
  r = await owner(`/api/notebooks/${nb}/studio`, post({ kind: 'quiz' }));
  assert.equal(r.status, 201);
  const q = r.data.note.data.questions[0];
  assert.equal(q.options.length, 4);
  assert.ok(q.answerIndex >= 0 && q.answerIndex < 4 && q.explanation);

  // timeline picks up 1969
  r = await owner(`/api/notebooks/${nb}/studio`, post({ kind: 'timeline' }));
  assert.ok(r.data.note.data.events.some(e => e.year === 1969));

  // manual note -> source -> citable in chat
  r = await owner(`/api/notebooks/${nb}/notes`, post({ title: 'My note', content: 'The quokka is a small marsupial famous for its friendly smile on Rottnest Island.' }));
  assert.equal(r.status, 201);
  const noteId = r.data.note.id;
  r = await owner(`/api/notebooks/${nb}/notes/${noteId}/to-source`, post({}));
  assert.equal(r.status, 201);
  assert.equal(r.data.source.kind, 'note');
  r = await owner(`/api/notebooks/${nb}/chat`, post({ question: 'Where does the quokka smile?' }));
  assert.match(r.data.message.citations[0].passage, /quokka/i);

  // sharing: viewer can read+chat, cannot add sources or delete; stranger 404
  r = await owner(`/api/notebooks/${nb}/shares`, post({ email: 'viewer@test.dev', role: 'viewer' }));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  r = await viewer(`/api/notebooks/${nb}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.notebook._role, 'viewer');
  r = await viewer(`/api/notebooks/${nb}/sources/text`, post({ title: 'x', text: 'viewer should not add this source at all please' }));
  assert.equal(r.status, 403);
  r = await viewer(`/api/notebooks/${nb}`, { method: 'DELETE' });
  assert.equal(r.status, 403);
  r = await viewer('/api/notebooks');
  assert.ok(r.data.notebooks.some(n => n.id === nb && n.role === 'viewer'));
  r = await stranger(`/api/notebooks/${nb}`);
  assert.equal(r.status, 404);
  // share to unknown email -> clear 404
  r = await owner(`/api/notebooks/${nb}/shares`, post({ email: 'nobody@test.dev', role: 'viewer' }));
  assert.equal(r.status, 404);
  // public link + revoke
  r = await owner(`/api/notebooks/${nb}/share/public`, post({}));
  assert.equal(r.status, 200);
  const token = r.data.path.split('/p/')[1];
  const pub = client();
  r = await pub('/api/public/' + token);
  assert.equal(r.status, 200);
  assert.equal(r.data.notebook.title, 'Shared NB');
  r = await owner(`/api/notebooks/${nb}/share/public`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  r = await pub('/api/public/' + token);
  assert.equal(r.status, 404);
  // guide + suggested questions
  r = await owner(`/api/notebooks/${nb}/guide`);
  assert.ok(r.data.suggestedQuestions.length >= 1 && r.data.topics.length >= 1);
});
