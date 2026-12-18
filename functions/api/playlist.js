/**
 * Cloudflare Pages Function: /api/playlist (https://glyph-music.pages.dev/api/playlist)
 *
 * POST -> saves a sanitized public playlist as `playlists/<id>.json` in `GITHUB_REPO`
 *         (+ optional `STATS_KV` cache) and returns `{ id, url, raw_url }`.
 * GET ?id=<id> -> returns the stored playlist JSON.
 */

const MAX_TRACKS = 300;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

function encodeUtf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function decodeUtf8Base64(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function genId(len = 8) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  let id = '';
  for (let i = 0; i < len; i++) id += chars[buf[i] % chars.length];
  return id;
}

function validId(id) {
  return typeof id === 'string' && /^[a-z0-9_-]{4,24}$/i.test(id);
}

function sanitizeTrack(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title || '').trim().slice(0, 200);
  if (!title) return null;
  const artist = String(raw.artist || '').trim().slice(0, 140);
  const album = typeof raw.album === 'string' && raw.album.trim() ? raw.album.trim().slice(0, 140) : undefined;
  let id = String(raw.id || '').trim().slice(0, 160);
  let source = String(raw.source || '').trim().slice(0, 40);
  if (!source || source === 'local' || id.startsWith('local:')) {
    source = 'lookup';
    id = `lookup:${artist} - ${title}`.slice(0, 160);
  }
  let artwork_url = typeof raw.artwork_url === 'string' ? raw.artwork_url.trim().slice(0, 500) : '';
  if (!/^https?:\/\//i.test(artwork_url)) artwork_url = undefined;
  const d = Number(raw.duration_secs);
  const duration_secs = Number.isInteger(d) && d > 0 && d < 36000 ? d : undefined;
  return { id, source, title, artist, album, duration_secs, artwork_url };
}

function ghHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    'User-Agent': 'Glyph-Public-Playlists/1.0',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}

export async function fetchPlaylistById(env, id) {
  if (!validId(id)) return null;
  if (env.STATS_KV) {
    const cached = await env.STATS_KV.get(`playlist_${id}`, { type: 'json' });
    if (cached) return cached;
  }
  const repo = env.GITHUB_REPO || 'egrionka/glyph-releases';
  const branch = env.GITHUB_BRANCH || 'main';
  const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/playlists/${id}.json`;
  const rRaw = await fetch(rawUrl);
  if (rRaw.ok) {
    const data = await rRaw.json();
    if (env.STATS_KV) await env.STATS_KV.put(`playlist_${id}`, JSON.stringify(data), { expirationTtl: 86400 });
    return data;
  }
  if (env.GITHUB_TOKEN) {
    const url = `https://api.github.com/repos/${repo}/contents/playlists/${id}.json?ref=${encodeURIComponent(branch)}`;
    const r = await fetch(url, { headers: ghHeaders(env) });
    if (r.ok) {
      const meta = await r.json();
      if (meta && meta.content) {
        const data = JSON.parse(decodeUtf8Base64(meta.content));
        if (env.STATS_KV) await env.STATS_KV.put(`playlist_${id}`, JSON.stringify(data), { expirationTtl: 86400 });
        return data;
      }
    }
  }
  return null;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet({ request, env }) {
  try {
    const u = new URL(request.url);
    const id = (u.searchParams.get('id') || '').trim();
    if (!validId(id)) return jsonResp({ error: 'Invalid playlist id' }, 400);
    const data = await fetchPlaylistById(env, id);
    if (!data) return jsonResp({ error: 'Playlist not found' }, 404);
    return jsonResp(data);
  } catch (e) {
    return jsonResp({ error: String(e && e.message ? e.message : e) }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  if (!env.GITHUB_TOKEN && !env.STATS_KV) {
    return jsonResp({ error: 'Server missing GITHUB_TOKEN or STATS_KV' }, 500);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ error: 'Invalid JSON' }, 400);
  }
  const name = String((body && body.name) || 'Плейлист Glyph').trim().slice(0, 80) || 'Плейлист Glyph';
  const rawTracks = body && Array.isArray(body.tracks) ? body.tracks : null;
  if (!rawTracks || rawTracks.length === 0) {
    return jsonResp({ error: 'Empty tracks' }, 400);
  }
  const tracks = rawTracks.slice(0, MAX_TRACKS).map(sanitizeTrack).filter(Boolean);
  if (tracks.length === 0) {
    return jsonResp({ error: 'No valid tracks' }, 400);
  }

  const id = genId(8);
  const doc = {
    v: 1,
    id,
    name,
    created_at: new Date().toISOString(),
    tracks,
  };

  if (env.STATS_KV) {
    await env.STATS_KV.put(`playlist_${id}`, JSON.stringify(doc));
  }

  const repo = env.GITHUB_REPO || 'egrionka/glyph-releases';
  const branch = env.GITHUB_BRANCH || 'main';
  if (env.GITHUB_TOKEN) {
    const putUrl = `https://api.github.com/repos/${repo}/contents/playlists/${id}.json`;
    const r = await fetch(putUrl, {
      method: 'PUT',
      headers: ghHeaders(env),
      body: JSON.stringify({
        message: `Share playlist ${id}`,
        content: encodeUtf8Base64(JSON.stringify(doc)),
        branch,
      }),
    });
    if (!r.ok && !env.STATS_KV) {
      return jsonResp({ error: `GitHub PUT failed: ${r.status}` }, 502);
    }
  }

  const origin = new URL(request.url).origin;
  return jsonResp({
    id,
    name,
    count: tracks.length,
    url: `${origin}/p/${id}`,
    raw_url: `${origin}/api/playlist?id=${id}`,
  });
}
