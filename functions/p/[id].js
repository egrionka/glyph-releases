/**
 * Cloudflare Pages Function: /p/<id> (https://glyph-music.pages.dev/p/<id>)
 *
 * Renders an open-in-app landing page for a shared public Glyph playlist.
 */

import { fetchPlaylistById } from '../api/playlist.js';

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function onRequestGet({ params, env, request }) {
  const id = String((params && params.id) || '').trim();
  const data = await fetchPlaylistById(env, id);
  if (!data) {
    return new Response(
      '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Плейлист не найден — Glyph</title><body style="background:#0d0d12;color:#f2f2f7;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:24px"><div><h1>Плейлист не найден</h1><p style="opacity:.7">Ссылка устарела или была указана с опечаткой.</p></div></body></html>',
      { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }

  const deepLink = `glyph://playlist/${encodeURIComponent(id)}`;
  const webUrl = request.url;
  const rows = (data.tracks || [])
    .slice(0, 100)
    .map((t, i) => `<li><span class="n">${i + 1}</span><span class="m"><b>${esc(t.title)}</b><small>${esc(t.artist)}</small></span></li>`)
    .join('');

  const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(data.name)} — Плейлист Glyph</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;background:#0d0d12;color:#f2f2f7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px 16px 48px}
  .wrap{max-width:620px;margin:0 auto;background:#171721;border:1px solid rgba(255,255,255,.08);border-radius:20px;padding:24px}
  h1{margin:0 0 6px;font-size:24px}
  .sub{color:#a1a1b5;font-size:14px;margin-bottom:18px}
  .btns{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:20px}
  .btn{display:inline-flex;align-items:center;justify-content:center;padding:11px 18px;border-radius:12px;text-decoration:none;font-weight:600;font-size:14px;cursor:pointer;border:0}
  .btn.pri{background:#ff4b8b;color:#fff}
  .btn.sec{background:rgba(255,255,255,.09);color:#f2f2f7}
  ol{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:8px}
  li{display:flex;align-items:center;gap:12px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,.03)}
  .n{width:24px;text-align:right;color:#8c8ca0;font-size:13px}
  .m{display:flex;flex-direction:column;min-width:0}
  .m b,.m small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .m small{color:#a1a1b5;font-size:12px}
</style>
</head>
<body>
<div class="wrap">
  <h1>${esc(data.name)}</h1>
  <div class="sub">Публичный плейлист Glyph · ${Number((data.tracks || []).length)} треков</div>
  <div class="btns">
    <a class="btn pri" href="${esc(deepLink)}">Открыть в Glyph</a>
    <button class="btn sec" onclick="navigator.clipboard&&navigator.clipboard.writeText(${esc(JSON.stringify(webUrl))}).then(()=>this.textContent='Скопировано!')">Копировать ссылку</button>
  </div>
  <ol>${rows}</ol>
</div>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
  });
}
