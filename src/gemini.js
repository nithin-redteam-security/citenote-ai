'use strict';
// Gemini REST API (generateContent). Key goes in x-goog-api-key header, never logged.
const MODEL = () => (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

async function geminiGenerate(apiKey, prompt, opts = {}) {
  return geminiGenerateParts(apiKey, [{ text: prompt }], opts);
}
async function geminiGenerateParts(apiKey, parts, opts = {}) {
  try {
    return await geminiGenerateOnce(apiKey, parts, opts);
  } catch (e) {
    // Free-tier per-minute quota: wait the suggested delay once and retry,
    // so users see an answer instead of a raw quota error.
    const m = /retry in ([\d.]+)s/i.exec(e.message || '');
    if (/quota|rate|429|503|high demand|overloaded|unavailable/i.test(e.message || '')) {
      const wait = m ? Math.min(35000, Math.ceil(parseFloat(m[1]) * 1000) + 1000) : 8000;
      await new Promise(r => setTimeout(r, wait));
      return geminiGenerateOnce(apiKey, parts, opts);
    }
    throw e;
  }
}
async function geminiGenerateOnce(apiKey, parts, { timeoutMs = 90000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${BASE}/models/${encodeURIComponent(MODEL())}:generateContent`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.3, maxOutputTokens: 1600 } }),
    });
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'Gemini request timed out' : 'Could not reach Gemini API');
  } finally { clearTimeout(timer); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data && data.error && data.error.message) || `Gemini API error (HTTP ${res.status})`;
    throw new Error(msg);
  }
  const outParts = data?.candidates?.[0]?.content?.parts || [];
  const text = outParts.map(p => p.text || '').join('').trim();
  if (!text) throw new Error('Gemini returned an empty response');
  return text;
}

async function geminiTest(apiKey) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  let res;
  try {
    res = await fetch(`${BASE}/models/${encodeURIComponent(MODEL())}`, {
      headers: { 'x-goog-api-key': apiKey }, signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'Gemini test timed out' : 'Could not reach Gemini API');
  } finally { clearTimeout(timer); }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data?.error?.message) || `Gemini rejected the key/model (HTTP ${res.status})`);
  }
  return true;
}

module.exports = { geminiGenerate, geminiGenerateParts, geminiTest, MODEL };
