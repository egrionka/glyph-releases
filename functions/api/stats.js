/**
 * Cloudflare Pages Function: /api/stats (https://glyph-music.pages.dev/api/stats)
 *
 * Accepts anonymous play/like/unlike batches from Glyph clients and updates
 * `stats/global.json` (+ `stats/state.json`) in the `egrionka/glyph-releases` repository.
 *
 * Environment variables (Cloudflare Pages -> Settings -> Variables and Secrets):
 * - GITHUB_TOKEN (Secret): Fine-grained PAT with "Contents: Read & Write" on `egrionka/glyph-releases`
 * - GITHUB_REPO (optional, default "egrionka/glyph-releases")
 * - GITHUB_BRANCH (optional, default "main")
 * - GITHUB_SYNC_INTERVAL_SEC (optional, default "300" when STATS_KV is bound)
 * - STATS_KV (optional KV binding): buffers bursts & writes snapshots to GitHub periodically
 */

const MAX_TRACKS_PUBLIC = 2000;
const MAX_ARTISTS_PUBLIC = 500;
const MAX_TRACKS_STATE = 4000;
const MAX_ARTISTS_STATE = 1000;
const MAX_EVENTS_PER_BATCH = 50;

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

async function sha256Short(input) {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest.slice(0, 8))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function emptyState() {
  return {
    v: 1,
    users: {},
    liked: {},
    tracks: {},
    artists: {},
    days: {},
    total_plays: 0,
    total_likes: 0,
  };
}

function utcDayKey(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

function bumpDay(state, dayKey, trackKey, kind) {
  if (!state.days || typeof state.days !== 'object') state.days = {};
  if (!state.days[dayKey] || typeof state.days[dayKey] !== 'object') state.days[dayKey] = {};
  const entry = state.days[dayKey][trackKey] || { plays: 0, likes: 0 };
  if (kind === 'play') entry.plays = (entry.plays || 0) + 1;
  else if (kind === 'like') entry.likes = (entry.likes || 0) + 1;
  else if (kind === 'unlike') entry.likes = Math.max(0, (entry.likes || 0) - 1);
  state.days[dayKey][trackKey] = entry;
}

function pruneOldDays(state, validTrackKeys) {
  if (!state.days || typeof state.days !== 'object') return;
  const cutoff = utcDayKey(Date.now() - 35 * 86400 * 1000);
  for (const d of Object.keys(state.days)) {
    if (d < cutoff) {
      delete state.days[d];
      continue;
    }
    const dayMap = state.days[d];
    if (dayMap && typeof dayMap === 'object') {
      for (const tk of Object.keys(dayMap)) {
        if (!validTrackKeys.has(tk)) delete dayMap[tk];
      }
      if (Object.keys(dayMap).length === 0) delete state.days[d];
    }
  }
}

function artistKey(artist) {
  const a = String(artist || '').trim().toLowerCase();
  if (!a || a === 'unknown') return '';
  return a.replace(/[^\p{L}\p{N}]+/gu, '');
}

function scoreOf(item) {
  return (item.plays || 0) + (item.likes || 0) * 3;
}

function sanitizeEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = raw.kind === 'play' || raw.kind === 'like' || raw.kind === 'unlike' ? raw.kind : '';
  const key = String(raw.key || '').trim().slice(0, 200);
  const title = String(raw.title || '').trim().slice(0, 200);
  const artist = String(raw.artist || '').trim().slice(0, 140);
  if (!kind || !key || !title) return null;
  let video_id = typeof raw.video_id === 'string' ? raw.video_id.trim() : '';
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(video_id)) video_id = undefined;
  let artwork_url = typeof raw.artwork_url === 'string' ? raw.artwork_url.trim().slice(0, 500) : '';
  if (!/^https?:\/\//i.test(artwork_url)) artwork_url = undefined;
  const d = Number(raw.duration_secs);
  const duration_secs = Number.isInteger(d) && d > 0 && d < 36000 ? d : undefined;
  return { kind, key, title, artist, video_id, artwork_url, duration_secs };
}

function applyEventsToState(state, uid, rawEvents) {
  if (!state.users || typeof state.users !== 'object') state.users = {};
  if (!state.liked || typeof state.liked !== 'object') state.liked = {};
  if (!state.tracks || typeof state.tracks !== 'object') state.tracks = {};
  if (!state.artists || typeof state.artists !== 'object') state.artists = {};
  if (!state.days || typeof state.days !== 'object') state.days = {};
  state.users[uid] = true;
  const today = utcDayKey();

  let applied = 0;
  for (const raw of rawEvents.slice(0, MAX_EVENTS_PER_BATCH)) {
    const ev = sanitizeEvent(raw);
    if (!ev) continue;
    applied++;

    const ak = artistKey(ev.artist);

    if (ev.kind === 'play') {
      state.total_plays = (state.total_plays || 0) + 1;
      bumpDay(state, today, ev.key, 'play');
      const cur = state.tracks[ev.key] || {
        key: ev.key,
        title: ev.title,
        artist: ev.artist,
        plays: 0,
        likes: 0,
      };
      cur.plays += 1;
      if (!cur.video_id && ev.video_id) cur.video_id = ev.video_id;
      if (!cur.artwork_url && ev.artwork_url) cur.artwork_url = ev.artwork_url;
      if (!cur.duration_secs && ev.duration_secs) cur.duration_secs = ev.duration_secs;
      if (!cur.artist && ev.artist) cur.artist = ev.artist;
      state.tracks[ev.key] = cur;

      if (ak) {
        const ar = state.artists[ak] || { key: ak, name: ev.artist, plays: 0, likes: 0 };
        ar.plays += 1;
        if (!ar.artwork_url && ev.artwork_url) ar.artwork_url = ev.artwork_url;
        state.artists[ak] = ar;
      }
    } else if (ev.kind === 'like') {
      if (!state.liked[ev.key]) state.liked[ev.key] = {};
      if (!state.liked[ev.key][uid]) {
        state.liked[ev.key][uid] = true;
        state.total_likes = (state.total_likes || 0) + 1;
        bumpDay(state, today, ev.key, 'like');
        const cur = state.tracks[ev.key] || {
          key: ev.key,
          title: ev.title,
          artist: ev.artist,
          plays: 0,
          likes: 0,
        };
        cur.likes += 1;
        if (!cur.video_id && ev.video_id) cur.video_id = ev.video_id;
        if (!cur.artwork_url && ev.artwork_url) cur.artwork_url = ev.artwork_url;
        if (!cur.duration_secs && ev.duration_secs) cur.duration_secs = ev.duration_secs;
        state.tracks[ev.key] = cur;

        if (ak) {
          const ar = state.artists[ak] || { key: ak, name: ev.artist, plays: 0, likes: 0 };
          ar.likes += 1;
          if (!ar.artwork_url && ev.artwork_url) ar.artwork_url = ev.artwork_url;
          state.artists[ak] = ar;
        }
      }
    } else if (ev.kind === 'unlike') {
      if (state.liked[ev.key] && state.liked[ev.key][uid]) {
        delete state.liked[ev.key][uid];
        if (Object.keys(state.liked[ev.key]).length === 0) delete state.liked[ev.key];
        state.total_likes = Math.max(0, (state.total_likes || 0) - 1);
        bumpDay(state, today, ev.key, 'unlike');
        if (state.tracks[ev.key]) {
          state.tracks[ev.key].likes = Math.max(0, (state.tracks[ev.key].likes || 0) - 1);
        }
        if (ak && state.artists[ak]) {
          state.artists[ak].likes = Math.max(0, (state.artists[ak].likes || 0) - 1);
        }
      }
    }
  }

  // Prune tracked maps to stay comfortably inside GitHub/KV object limits.
  const trackList = Object.values(state.tracks).sort((a, b) => scoreOf(b) - scoreOf(a) || (b.plays || 0) - (a.plays || 0));
  if (trackList.length > MAX_TRACKS_STATE) {
    const keep = new Set(trackList.slice(0, MAX_TRACKS_STATE).map((t) => t.key));
    for (const k of Object.keys(state.tracks)) {
      if (!keep.has(k)) {
        delete state.tracks[k];
        delete state.liked[k];
      }
    }
  }
  const artistList = Object.values(state.artists).sort((a, b) => scoreOf(b) - scoreOf(a) || (b.plays || 0) - (a.plays || 0));
  if (artistList.length > MAX_ARTISTS_STATE) {
    const keep = new Set(artistList.slice(0, MAX_ARTISTS_STATE).map((a) => a.key));
    for (const k of Object.keys(state.artists)) {
      if (!keep.has(k)) delete state.artists[k];
    }
  }
  pruneOldDays(state, new Set(Object.keys(state.tracks)));

  return applied;
}

function buildWindowList(state, daysBack, limit = 200) {
  const cutoff = utcDayKey(Date.now() - Math.max(0, daysBack - 1) * 86400 * 1000);
  const agg = {};
  for (const [day, map] of Object.entries(state.days || {})) {
    if (day < cutoff || !map || typeof map !== 'object') continue;
    for (const [tk, counts] of Object.entries(map)) {
      if (!state.tracks[tk]) continue;
      if (!agg[tk]) agg[tk] = { plays: 0, likes: 0 };
      agg[tk].plays += counts.plays || 0;
      agg[tk].likes += counts.likes || 0;
    }
  }
  return Object.entries(agg)
    .filter(([, c]) => c.plays > 0 || c.likes > 0)
    .map(([tk, c]) => {
      const base = state.tracks[tk];
      return {
        key: base.key,
        title: base.title,
        artist: base.artist,
        ...(base.video_id ? { video_id: base.video_id } : {}),
        ...(base.artwork_url ? { artwork_url: base.artwork_url } : {}),
        ...(base.duration_secs ? { duration_secs: base.duration_secs } : {}),
        plays: c.plays,
        likes: c.likes,
      };
    })
    .sort((a, b) => scoreOf(b) - scoreOf(a) || b.plays - a.plays)
    .slice(0, limit);
}

function buildPublicSnapshot(state) {
  const tracks = Object.values(state.tracks || {})
    .filter((t) => (t.plays || 0) > 0 || (t.likes || 0) > 0)
    .sort((a, b) => scoreOf(b) - scoreOf(a) || (b.plays || 0) - (a.plays || 0))
    .slice(0, MAX_TRACKS_PUBLIC);
  const artists = Object.values(state.artists || {})
    .filter((a) => (a.plays || 0) > 0 || (a.likes || 0) > 0)
    .sort((a, b) => scoreOf(b) - scoreOf(a) || (b.plays || 0) - (a.plays || 0))
    .slice(0, MAX_ARTISTS_PUBLIC);
  const trending_7d = buildWindowList(state, 7, 200);
  const top_30d = buildWindowList(state, 30, 200);
  return {
    v: 1,
    updated_at: new Date().toISOString(),
    total_plays: state.total_plays || 0,
    total_likes: state.total_likes || 0,
    total_users: Object.keys(state.users || {}).length,
    tracks,
    trending_7d,
    top_30d,
    artists,
  };
}

function ghHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    'User-Agent': 'Glyph-Community-Stats/1.0',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}

async function ghGetJson(env, path) {
  const repo = env.GITHUB_REPO || 'egrionka/glyph-releases';
  const branch = env.GITHUB_BRANCH || 'main';
  const url = `https://api.github.com/repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`;
  const r = await fetch(url, { headers: ghHeaders(env) });
  if (r.status === 404) return { sha: null, data: null };
  if (!r.ok) throw new Error(`GitHub GET ${path}: ${r.status}`);
  const meta = await r.json();
  const data = meta && meta.content ? JSON.parse(decodeUtf8Base64(meta.content)) : null;
  return { sha: meta.sha || null, data };
}

async function ghPutJson(env, path, obj, sha, message) {
  const repo = env.GITHUB_REPO || 'egrionka/glyph-releases';
  const branch = env.GITHUB_BRANCH || 'main';
  const url = `https://api.github.com/repos/${repo}/contents/${path}`;
  const payload = {
    message,
    content: encodeUtf8Base64(JSON.stringify(obj)),
    branch,
  };
  if (sha) payload.sha = sha;
  const r = await fetch(url, {
    method: 'PUT',
    headers: ghHeaders(env),
    body: JSON.stringify(payload),
  });
  return r;
}

async function syncStateAndGlobalToGitHub(env, state, snapshot) {
  const stateMeta = await ghGetJson(env, 'stats/state.json');
  const r1 = await ghPutJson(env, 'stats/state.json', state, stateMeta.sha, 'Update community state');
  if (r1.status === 409 || r1.status === 422) return false;
  if (!r1.ok) throw new Error(`GitHub PUT stats/state.json: ${r1.status}`);

  const globMeta = await ghGetJson(env, 'stats/global.json');
  const r2 = await ghPutJson(env, 'stats/global.json', snapshot, globMeta.sha, 'Update community stats');
  if (r2.status === 409 || r2.status === 422) return false;
  if (!r2.ok) throw new Error(`GitHub PUT stats/global.json: ${r2.status}`);
  return true;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet({ env }) {
  try {
    if (env.STATS_KV) {
      const cached = await env.STATS_KV.get('community_global_v1', { type: 'json' });
      if (cached) return jsonResp(cached);
    }
    if (env.GITHUB_TOKEN) {
      const { data } = await ghGetJson(env, 'stats/global.json');
      if (data) return jsonResp(data);
    }
    return jsonResp(buildPublicSnapshot(emptyState()));
  } catch (e) {
    return jsonResp({ error: String(e && e.message ? e.message : e) }, 500);
  }
}

export async function onRequestPost({ request, env, waitUntil }) {
  if (!env.GITHUB_TOKEN && !env.STATS_KV) {
    return jsonResp({ error: 'Server missing GITHUB_TOKEN or STATS_KV' }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ error: 'Invalid JSON' }, 400);
  }

  const deviceId = body && typeof body.device_id === 'string' ? body.device_id.trim() : '';
  const events = body && Array.isArray(body.events) ? body.events : null;
  if (deviceId.length < 16 || deviceId.length > 128 || !events || events.length === 0) {
    return jsonResp({ error: 'Invalid payload' }, 400);
  }

  const uid = await sha256Short(deviceId);

  // Fast KV-backed path when Cloudflare KV is bound (syncs snapshot to GitHub periodically).
  if (env.STATS_KV) {
    const state = (await env.STATS_KV.get('community_state_v1', { type: 'json' })) || emptyState();
    const applied = applyEventsToState(state, uid, events);
    const snapshot = buildPublicSnapshot(state);
    await env.STATS_KV.put('community_state_v1', JSON.stringify(state));
    await env.STATS_KV.put('community_global_v1', JSON.stringify(snapshot));

    if (env.GITHUB_TOKEN) {
      const intervalMs = (Number(env.GITHUB_SYNC_INTERVAL_SEC) || 300) * 1000;
      const lastSync = Number(await env.STATS_KV.get('community_last_gh_sync')) || 0;
      const now = Date.now();
      if (now - lastSync >= intervalMs) {
        await env.STATS_KV.put('community_last_gh_sync', String(now));
        waitUntil(syncStateAndGlobalToGitHub(env, state, snapshot).catch(() => {}));
      }
    }
    return jsonResp({ ok: true, applied });
  }

  // Direct GitHub Contents API path with retry on 409 SHA conflicts.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const existing = await ghGetJson(env, 'stats/state.json');
      const state = existing.data || emptyState();
      const applied = applyEventsToState(state, uid, events);
      const snapshot = buildPublicSnapshot(state);

      const r1 = await ghPutJson(env, 'stats/state.json', state, existing.sha, 'Update community state');
      if (r1.status === 409 || r1.status === 422) continue;
      if (!r1.ok) throw new Error(`GitHub PUT stats/state.json: ${r1.status}`);

      const globMeta = await ghGetJson(env, 'stats/global.json');
      const r2 = await ghPutJson(env, 'stats/global.json', snapshot, globMeta.sha, 'Update community stats');
      if (r2.status === 409 || r2.status === 422) continue;
      if (!r2.ok) throw new Error(`GitHub PUT stats/global.json: ${r2.status}`);

      return jsonResp({ ok: true, applied });
    } catch (e) {
      if (attempt === 2) {
        return jsonResp({ error: String(e && e.message ? e.message : e) }, 502);
      }
    }
  }
  return jsonResp({ error: 'GitHub conflict, retry later' }, 503);
}
