// Превью ссылок Glyph в Telegram, Discord и др.: их боты не запускают JavaScript и не видят часть после «#»,
// поэтому данные трека идут в обычной части ссылки (/t/?y=…&a=…&n=…&d=…), а здесь подставляются в теги og:*.
// Название — параметр `n` (старое имя `t` тоже читается).
// Работает только для /t/…, остальной сайт отдаётся как есть.

const clip = (s, n) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
const fmt = (d) => `${Math.floor(d / 60)}:${String(d % 60).padStart(2, '0')}`;

class SetContent {
  constructor(value) { this.value = value; }
  element(el) { el.setAttribute('content', this.value); }
}
class SetText {
  constructor(value) { this.value = value; }
  element(el) { el.setInnerContent(this.value); }
}
class AppendHead {
  constructor(html) { this.html = html; }
  element(el) { el.append(this.html, { html: true }); }
}

export async function onRequest(ctx) {
  const res = await ctx.next();
  const url = new URL(ctx.request.url);
  const ct = res.headers.get('content-type') || '';
  if (!res.ok || !ct.includes('text/html')) return res;

  const p = url.searchParams;
  let y = clip(p.get('y'), 20);
  if (!/^[\w-]{6,20}$/.test(y)) y = '';
  const a = clip(p.get('a'), 200);
  const t = clip(p.get('n') || p.get('t'), 300);
  let d = parseInt(p.get('d'), 10);
  if (!(d > 0 && d < 36000)) d = 0;
  if (!y && !(a && t)) return res;

  const title = a && t ? `${a} — ${t}` : t || a;
  const desc = `▶ ${d ? fmt(d) + ' · ' : ''}Glyph`;
  const image = y ? `https://i.ytimg.com/vi/${y}/hqdefault.jpg` : `${url.origin}/og.png`;

  const out = new HTMLRewriter()
    .on('title', new SetText(`${title} · Glyph`))
    .on('meta[property="og:title"]', new SetContent(title))
    .on('meta[property="og:description"]', new SetContent(desc))
    .on('meta[name="description"]', new SetContent(desc))
    .on('head', new AppendHead(
      `<meta property="og:image" content="${image}">`
      + `<meta property="og:type" content="music.song">`
      + `<meta property="og:site_name" content="Glyph">`
      + `<meta name="twitter:card" content="${y ? 'summary_large_image' : 'summary'}">`
    ))
    .transform(res);
  const h = new Headers(out.headers);
  h.set('Cache-Control', 'public, max-age=600');
  return new Response(out.body, { status: out.status, headers: h });
}
