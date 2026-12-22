'use strict';
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');

const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  try {
    const [, salt, hash] = stored.split('$');
    const calc = crypto.scryptSync(password, salt, 64);
    return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
  } catch { return false; }
}

// AES-256-GCM encryption for per-user API keys. Secret never leaves server.
function encryptSecret(plaintext, appSecret) {
  const key = crypto.createHash('sha256').update(appSecret).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}
function decryptSecret(payload, appSecret) {
  const [, ivB, tagB, dataB] = payload.split('.');
  const key = crypto.createHash('sha256').update(appSecret).digest();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB, 'base64')), decipher.final()]).toString('utf8');
}

// ---------- Chunking ----------
function chunkText(text, size = 900, overlap = 150) {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  if (!clean) return [];
  const paras = clean.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const units = [];
  for (const p of paras) {
    if (p.length <= size) units.push(p);
    else {
      // Word-window split: sentence regexes drop text when lines have no
      // punctuation (e.g. timestamped YouTube transcripts).
      const words = p.replace(/\n+/g, ' ').split(/\s+/).filter(Boolean);
      let buf = '';
      for (const w of words) {
        if ((buf + ' ' + w).length > size && buf) {
          units.push(buf.trim());
          buf = buf.slice(-overlap).split(/\s+/).slice(1).join(' ') + ' ' + w;
        } else buf = buf ? buf + ' ' + w : w;
      }
      if (buf.trim()) units.push(buf.trim());
    }
  }
  const chunks = [];
  let buf = '';
  for (const u of units) {
    if ((buf + '\n\n' + u).length > size && buf) {
      chunks.push(buf.trim());
      buf = buf.slice(-overlap) + '\n\n' + u;
      if (buf.length > size) buf = u;
    } else buf = buf ? buf + '\n\n' + u : u;
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks.filter(Boolean);
}

// ---------- Retrieval (BM25-style) ----------
const STOP = new Set('the a an and or of to in is are was were for on with as by at from this that it be has have had not but what when where which who whom how why can could should would do does did i you he she we they my your his her our their me him them us am an'.split(' '));
function tokenize(s) {
  return (String(s).toLowerCase().match(/[a-z0-9][a-z0-9_-]{1,}/g) || []).filter(t => !STOP.has(t));
}
function retrieve(chunks, query, topK = 6) {
  const qTerms = [...new Set(tokenize(query))];
  if (!qTerms.length || !chunks.length) return [];
  const N = chunks.length;
  const df = new Map();
  const docTokens = chunks.map(c => tokenize(c.text));
  for (const toks of docTokens) for (const t of new Set(toks)) df.set(t, (df.get(t) || 0) + 1);
  const avgLen = docTokens.reduce((a, t) => a + t.length, 0) / Math.max(1, N);
  const k1 = 1.5, b = 0.75;
  const scored = chunks.map((c, i) => {
    const toks = docTokens[i];
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const term of qTerms) {
      const f = tf.get(term) || 0;
      if (!f) continue;
      const idf = Math.log(1 + (N - (df.get(term) || 0) + 0.5) / ((df.get(term) || 0) + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * toks.length / Math.max(1, avgLen)));
    }
    // small phrase bonus
    if (query.trim().length > 8 && c.text.toLowerCase().includes(query.trim().toLowerCase())) score += 2;
    return { ...c, score };
  }).filter(c => c.score > 0).sort((a, b2) => b2.score - a.score);
  return scored.slice(0, topK);
}

// ---------- SSRF protection ----------
function isPrivateIP(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === '::1' || s === '::') return true;
    if (s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb')) return true; // link-local
    if (s.startsWith('fc') || s.startsWith('fd')) return true; // unique local
    if (s.startsWith('ff')) return true; // multicast
    const mapped = s.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIP(mapped[1]);
    return false;
  }
  return true; // unknown -> block
}
async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('Invalid URL'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only http/https URLs are allowed');
  if (u.username || u.password) throw new Error('URLs with credentials are not allowed');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Blocked: local/internal hostnames are not allowed');
  }
  if (net.isIP(host)) {
    if (isPrivateIP(host)) throw new Error('Blocked: private/reserved IP addresses are not allowed');
    return u;
  }
  let records;
  try { records = await dns.lookup(host, { all: true }); }
  catch { throw new Error('Could not resolve that hostname'); }
  if (!records.length || records.some(r => isPrivateIP(r.address))) {
    throw new Error('Blocked: hostname resolves to a private/reserved address');
  }
  return u;
}
async function fetchPublicUrl(raw, { timeoutMs = 10000, maxBytes = 5 * 1024 * 1024 } = {}) {
  let current = raw;
  for (let hop = 0; hop <= 3; hop++) {
    const u = await assertPublicUrl(current);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(u, { redirect: 'manual', signal: ctrl.signal, headers: { 'User-Agent': 'CiteNoteAI/1.0 (+source importer)', Accept: 'text/html,text/plain,*/*' } });
    } catch (e) {
      clearTimeout(timer);
      throw new Error(e.name === 'AbortError' ? 'URL fetch timed out' : 'Could not fetch that URL');
    }
    clearTimeout(timer);
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error('Redirect without location');
      current = new URL(loc, u).toString();
      continue; // re-validated at top of loop
    }
    if (!res.ok) throw new Error(`URL returned HTTP ${res.status}`);
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (type && !/(text\/|application\/xhtml)/.test(type)) throw new Error('That URL is not a readable web page (content-type: ' + type.split(';')[0] + ')');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('Page is too large (max 5 MB)');
    return { url: u.toString(), html: buf.toString('utf8'), contentType: type };
  }
  throw new Error('Too many redirects');
}
function htmlToText(html) {
  let title = '';
  const tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (tm) title = decodeEntities(tm[1].replace(/\s+/g, ' ').trim());
  let s = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr|blockquote)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return { title, text: s };
}
function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(+n); } catch { return ' '; } });
}
function sentencesOf(text, max = 40) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return (clean.match(/[^.!?]+[.!?]+["')\]]*/g) || [clean]).map(s => s.trim()).filter(s => s.length > 25).slice(0, max);
}

module.exports = { id, now, sha256, hashPassword, verifyPassword, encryptSecret, decryptSecret, chunkText, tokenize, retrieve, isPrivateIP, assertPublicUrl, fetchPublicUrl, htmlToText, sentencesOf };
