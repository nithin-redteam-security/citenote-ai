'use strict';
const JSZip = require('jszip');
const U = require('./util');

const xmlText = (xml, tag) => {
  const out = [];
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  let m; while ((m = re.exec(xml))) out.push(U.htmlToText(m[1]).text || m[1]);
  return out;
};
const decode = s => String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");

async function extractPptx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files)
    .filter(n => /^ppt\/(slides|notesSlides)\/slide\d+\.xml$/.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!names.length) throw new Error('No slides found in that PPTX');
  const parts = [];
  for (const n of names) {
    const xml = await zip.files[n].async('string');
    const texts = xmlText(xml, 'a:t').map(decode).filter(Boolean);
    if (texts.length) parts.push(`Slide ${parts.length + 1}: ${texts.join(' ')}`);
  }
  return parts.join('\n\n');
}

async function extractXlsx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  let shared = [];
  if (zip.files['xl/sharedStrings.xml']) {
    const xml = await zip.files['xl/sharedStrings.xml'].async('string');
    shared = (xml.match(/<si>[\s\S]*?<\/si>/g) || []).map(si => xmlText(si, 't').map(decode).join(''));
  }
  const sheets = Object.keys(zip.files).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort();
  if (!sheets.length) throw new Error('No sheets found in that XLSX');
  const out = [];
  for (const name of sheets) {
    const xml = await zip.files[name].async('string');
    const rows = xml.match(/<row[^>]*>[\s\S]*?<\/row>/g) || [];
    const lines = rows.map(row => {
      const cells = row.match(/<c[^>]*(?:\/>|>[\s\S]*?<\/c>)/g) || [];
      return cells.map(c => {
        if (/t="s"/.test(c)) { const v = (c.match(/<v>([\s\S]*?)<\/v>/) || [])[1]; return shared[Number(v)] ?? ''; }
        if (/t="inlineStr"/.test(c)) return xmlText(c, 't').map(decode).join('');
        const v = (c.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        return v ? decode(v) : '';
      }).join(', ');
    }).filter(l => l.replace(/,/g, '').trim());
    if (lines.length) out.push(lines.join('\n'));
  }
  return out.join('\n\n');
}

async function extractEpub(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files)
    .filter(n => /\.(xhtml|html|htm)$/i.test(n) && !/nav|toc/i.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!names.length) throw new Error('No readable chapters found in that ePub');
  const parts = [];
  for (const n of names.slice(0, 200)) {
    const html = await zip.files[n].async('string');
    const { text } = U.htmlToText(html);
    if (text.length > 40) parts.push(text);
  }
  return parts.join('\n\n');
}

// YouTube: public captions only. Clear error when unavailable.
function youtubeId(url) {
  try {
    const u = new URL(url);
    if (/(^|\.)youtube\.com$/.test(u.hostname)) return u.searchParams.get('v') || (u.pathname.match(/\/(shorts|live|embed)\/([\w-]{6,})/) || [])[2] || null;
    if (u.hostname === 'youtu.be') return u.pathname.slice(1) || null;
  } catch {}
  return null;
}
async function fetchYouTubeCaptions(videoId) {
  const pageRes = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en' },
  });
  if (!pageRes.ok) throw new Error('Could not open that YouTube video');
  const html = await pageRes.text();
  const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1]?.replace(/ - YouTube$/, '').trim() || 'YouTube video';
  const m = html.match(/"captionTracks":(\[.*?\])/);
  if (!m) throw new Error('No public captions are available for this YouTube video, so it cannot be added as a source. Try a video with captions, or paste a transcript instead.');
  let tracks; try { tracks = JSON.parse(m[1].replace(/\\u0026/g, '&')); } catch { throw new Error('Could not read captions for this YouTube video'); }
  const track = tracks.find(t => /^en/.test(t.languageCode)) || tracks[0];
  if (!track?.baseUrl) throw new Error('No public captions are available for this YouTube video');
  const capUrl = new URL(track.baseUrl.replace(/\\u0026/g, '&'));
  if (!/(^|\.)youtube\.com$/.test(capUrl.hostname)) throw new Error('Unexpected caption host — blocked');
  const capRes = await fetch(capUrl);
  if (!capRes.ok) throw new Error('Could not download captions for this YouTube video');
  const xml = await capRes.text();
  const lines = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map(x => decode(x[1].replace(/<[^>]+>/g, ''))).filter(Boolean);
  const text = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (text.length < 50) throw new Error('Captions for this YouTube video were empty');
  // Some caption tracks return repeated outro fragments instead of the real
  // transcript. Detect low vocabulary diversity and let caller fall back.
  const words = text.toLowerCase().match(/[a-z0-9']+/g) || [];
  if (words.length > 200 && new Set(words).size / words.length < 0.08) {
    throw new Error('Captions for this YouTube video were incomplete');
  }
  return { title: decode(title), text };
}

// Public Google Docs/Slides/Sheets links via export endpoints.
// Private files need Google OAuth (phase 2) — detected and reported honestly.
function googleDocExport(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== 'docs.google.com') return null;
    let m = u.pathname.match(/\/document\/d\/([\w-]+)/);
    if (m) return { kind: 'gdoc', exportUrl: `https://docs.google.com/document/d/${m[1]}/export?format=txt` };
    m = u.pathname.match(/\/presentation\/d\/([\w-]+)/);
    if (m) return { kind: 'gslides', exportUrl: `https://docs.google.com/presentation/d/${m[1]}/export/txt` };
    m = u.pathname.match(/\/spreadsheets\/d\/([\w-]+)/);
    if (m) return { kind: 'gsheets', exportUrl: `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv` };
  } catch {}
  return null;
}

module.exports = { extractPptx, extractXlsx, extractEpub, youtubeId, fetchYouTubeCaptions, googleDocExport, decode };
