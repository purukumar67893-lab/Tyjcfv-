import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { Readable } from 'stream';
import zlib from 'zlib';
import type {
  BrowseResponse,
  CuratedCollection,
  GenreItem,
  HomeCatalogResponse,
  MediaDetail,
  MediaItem,
  MediaType,
  PagerInfo,
} from './src/types/media.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const API_BASE_V3 = 'https://api2.imdb3.shop/api';
const API_BASE_V4 = 'https://api2.imdb4.shop';

const REQUEST_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://netmirror.gold',
  Referer: 'https://netmirror.gold/',
};

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 600;
const cache = new Map<string, CacheEntry<unknown>>();
const lastGoodCache = new Map<string, unknown>();

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

function getStaleFallback<T>(key: string): T | null {
  return (lastGoodCache.get(key) as T | undefined) ?? null;
}

function setCached<T>(key: string, data: T, ttlMs: number): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of cache) {
      if (now > v.expiresAt) cache.delete(k);
    }
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
  }
  cache.set(key, { data, expiresAt: Date.now() + ttlMs });
  if (lastGoodCache.size >= MAX_CACHE_ENTRIES && !lastGoodCache.has(key)) {
    const oldestKey = lastGoodCache.keys().next().value;
    if (oldestKey !== undefined) lastGoodCache.delete(oldestKey);
  }
  lastGoodCache.set(key, data);
}

function isSafePublicHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.startsWith('10.') ||
      host.startsWith('127.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchJson<T>(url: string, timeoutMs = 9000, retries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: REQUEST_HEADERS,
        signal: controller.signal,
      });
      if (!res.ok) {
        if (attempt < retries && (res.status === 502 || res.status === 503 || res.status === 504)) {
          lastError = new Error(`Upstream HTTP ${res.status}`);
          continue;
        }
        throw new Error(`Upstream HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      lastError = err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (isAbort || attempt >= retries) {
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/^"+|"+$/g, '')
    .replace(/\\"/g, '"')
    .replace(/\\n/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function upgradeImageUrl(raw: unknown): string {
  let url = cleanText(raw);
  if (!url) return '';
  if (url.startsWith('//')) {
    url = `https:${url}`;
  } else if (url.startsWith('http://')) {
    url = url.replace(/^http:\/\//i, 'https://');
  }
  // Upgrade tiny Amazon/IMDb thumbnails (e.g. UY300_) to sharp HD posters (UX1000_)
  if (/m\.media-amazon\.com/i.test(url) && /\._V1_.*?\.(jpg|jpeg|png|webp)$/i.test(url)) {
    url = url.replace(/\._V1_.*?\.(jpg|jpeg|png|webp)$/i, '._V1_FMjpg_UX1000_.jpg');
  }
  return url;
}

function parseReleaseYear(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  const str = String(raw).trim();
  if (/^\d{4}$/.test(str)) return str;
  if (/^\d{9,11}$/.test(str)) {
    const ms = Number(str) * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getUTCFullYear())) {
      return String(d.getUTCFullYear());
    }
  }
  const yearMatch = str.match(/\b(19|20)\d{2}\b/);
  return yearMatch ? yearMatch[0] : str;
}

function normalizeRating(raw: unknown): string {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return '—';
  return num.toFixed(1);
}

function normalizeMediaType(raw: unknown): MediaType {
  const s = String(raw || '').toLowerCase();
  return s === 'tv' || s === 'series' ? 'tv' : 'movie';
}

interface RawMediaRow {
  id?: string | number;
  title?: string;
  backdrop_path?: string;
  release_date?: string | number;
  media_type?: string;
  vote_average?: string | number;
  cn?: string;
  country?: string;
  genre?: Array<string | number>;
  info?: string;
  dis?: string;
  duration?: string | number;
  trailer?: string;
  season?: Array<{ se?: number; ep?: number; allEp?: string }> | null;
  stafflist?: Array<{
    staffId?: string;
    name?: string;
    character?: string;
    avatarUrl?: string;
  }>;
  subjectid?: string;
  tm_id?: string;
}

let genreLookupCache: Record<string, string> = {};

const EXCLUDED_GENRE_TIDS = new Set(['101', '315', '273']);

async function loadGenres(): Promise<GenreItem[]> {
  const cached = getCached<GenreItem[]>('genres');
  if (cached) return cached;

  const raw = await fetchJson<{ results?: Array<{ tid?: string; name?: string; count?: string }> }>(
    `${API_BASE_V3}/genre`
  );
  const allClean: GenreItem[] = (raw.results || [])
    .filter((g) => g.tid && g.name)
    .map((g) => ({
      tid: String(g.tid),
      name: cleanText(g.name),
      count: Number(g.count || 0),
    }));

  const lookup: Record<string, string> = {};
  for (const g of allClean) {
    lookup[g.tid] = g.name;
  }
  genreLookupCache = lookup;

  const seenNames = new Set<string>();
  const genres = allClean
    .filter((g) => !EXCLUDED_GENRE_TIDS.has(g.tid) && g.count >= 10)
    .sort((a, b) => b.count - a.count)
    .filter((g) => {
      const key = g.name.toLowerCase();
      if (seenNames.has(key)) return false;
      seenNames.add(key);
      return true;
    });

  setCached('genres', genres, 6 * 60 * 60 * 1000);
  return genres;
}

function mapMediaItem(row: RawMediaRow): MediaItem {
  const genreIds = Array.isArray(row.genre) ? row.genre.map(String) : [];
  const genres = genreIds
    .map((gid) => genreLookupCache[gid])
    .filter((name): name is string => Boolean(name));

  return {
    id: String(row.id || ''),
    title: cleanText(row.title) || 'Untitled',
    backdropPath: upgradeImageUrl(row.backdrop_path),
    releaseYear: parseReleaseYear(row.release_date),
    releaseDateRaw: cleanText(String(row.release_date ?? '')),
    mediaType: normalizeMediaType(row.media_type),
    voteAverage: normalizeRating(row.vote_average),
    country: cleanText(row.country || row.cn || ''),
    genreIds,
    genres,
    info: cleanText(row.info),
  };
}

function mapMediaDetail(row: RawMediaRow): MediaDetail {
  const base = mapMediaItem(row);
  const durationSec = Number(row.duration || 0);
  const durationMinutes =
    Number.isFinite(durationSec) && durationSec > 60 ? Math.round(durationSec / 60) : null;

  return {
    ...base,
    description: cleanText(row.dis) || 'No synopsis available for this title yet.',
    durationMinutes,
    trailerUrl: cleanText(row.trailer),
    seasons: Array.isArray(row.season)
      ? row.season.map((s) => ({
          se: Number(s.se || 1),
          ep: Number(s.ep || 1),
          allEp: s.allEp || '',
        }))
      : [],
    cast: Array.isArray(row.stafflist)
      ? Array.from(
          row.stafflist
            .filter((c) => c.name)
            .reduce((acc, c) => {
              const staffId = String(c.staffId || c.name);
              const existing = acc.get(staffId);
              const role = cleanText(c.character);
              if (existing) {
                if (role && !existing.character.includes(role)) {
                  existing.character = existing.character
                    ? `${existing.character} / ${role}`
                    : role;
                }
              } else {
                acc.set(staffId, {
                  staffId,
                  name: cleanText(c.name),
                  character: role,
                  avatarUrl: upgradeImageUrl(c.avatarUrl),
                });
              }
              return acc;
            }, new Map<string, { staffId: string; name: string; character: string; avatarUrl: string }>())
            .values()
        ).slice(0, 16)
      : [],
    subjectId: cleanText(row.subjectid),
    tmdbId: cleanText(row.tm_id),
  };
}

function mapPager(rawPager: unknown, fallbackCount: number): PagerInfo {
  const p = (rawPager && typeof rawPager === 'object' ? rawPager : {}) as Record<string, unknown>;
  return {
    currentPage: Number(p.current_page || 0),
    itemsPerPage: Number(p.items_per_page || 30),
    totalPages: Number(p.total_pages || 1),
    totalResults: Number(p.total_results || fallbackCount),
  };
}

const NON_ENGLISH_TAG_REGEX =
  /\[(hindi|telugu|tamil|malayalam|kannada|punjabi|marathi|bengali|bhojpuri|gujarati|urdu|chinese|korean|japanese|spanish|french|cam|dual audio)\]/i;
const NON_HINDI_TAG_REGEX =
  /\[(telugu|tamil|malayalam|kannada|punjabi|marathi|bengali|bhojpuri|gujarati)\]/i;

function filterByLanguage(items: MediaItem[], mode: 'hindi' | 'english'): MediaItem[] {
  if (mode === 'hindi') {
    return items.filter((item) => !NON_HINDI_TAG_REGEX.test(item.title));
  }
  return items.filter(
    (item) =>
      !NON_ENGLISH_TAG_REGEX.test(item.title) &&
      !/\bhindi\s*dubbed\b/i.test(item.title)
  );
}

const VIRTUAL_LANGUAGE_COLLECTIONS: Record<
  string,
  {
    title: string;
    subtitle: string;
    type: '1' | '2';
    lang: 'hindi' | 'english';
  }
> = {
  'hindi-movies': {
    title: 'Hindi Movies',
    subtitle: 'Bollywood releases & Hindi-dubbed cinema organized in Hindi',
    type: '1',
    lang: 'hindi',
  },
  'english-movies': {
    title: 'English Movies',
    subtitle: 'Original English Hollywood & international feature films',
    type: '1',
    lang: 'english',
  },
  'hindi-series': {
    title: 'Hindi Web Series',
    subtitle: 'Popular Hindi originals & Hindi-dubbed episodic series',
    type: '2',
    lang: 'hindi',
  },
  'english-series': {
    title: 'English Web Series',
    subtitle: 'Original English drama, thriller & sci-fi web series',
    type: '2',
    lang: 'english',
  },
};

const CURATED_COLLECTION_META: Array<{ id: string; title: string; subtitle: string }> = [
  { id: '11', title: 'Trending Now', subtitle: 'Most watched films and web series across regions' },
  {
    id: 'hindi-movies',
    title: VIRTUAL_LANGUAGE_COLLECTIONS['hindi-movies'].title,
    subtitle: VIRTUAL_LANGUAGE_COLLECTIONS['hindi-movies'].subtitle,
  },
  {
    id: 'english-movies',
    title: VIRTUAL_LANGUAGE_COLLECTIONS['english-movies'].title,
    subtitle: VIRTUAL_LANGUAGE_COLLECTIONS['english-movies'].subtitle,
  },
  {
    id: 'hindi-series',
    title: VIRTUAL_LANGUAGE_COLLECTIONS['hindi-series'].title,
    subtitle: VIRTUAL_LANGUAGE_COLLECTIONS['hindi-series'].subtitle,
  },
  {
    id: 'english-series',
    title: VIRTUAL_LANGUAGE_COLLECTIONS['english-series'].title,
    subtitle: VIRTUAL_LANGUAGE_COLLECTIONS['english-series'].subtitle,
  },
  { id: '15', title: 'South Indian Cinema', subtitle: 'Telugu, Tamil, Malayalam, and Kannada standouts' },
  { id: '18', title: 'K-Drama Essentials', subtitle: 'Korean series and limited romance thrillers' },
  { id: '9', title: 'Top Rated Series', subtitle: 'Critically acclaimed episodic storytelling' },
];

async function fetchCollection(id: string, page = 0): Promise<BrowseResponse & { title?: string }> {
  const cacheKey = `collection:${id}:${page}`;
  const cached = getCached<BrowseResponse>(cacheKey);
  if (cached) return cached;

  await loadGenres().catch(() => []);

  const virtualMeta = VIRTUAL_LANGUAGE_COLLECTIONS[id];
  if (virtualMeta) {
    const params = new URLSearchParams({
      page: String(page),
      type: virtualMeta.type,
      sort_by: 'date',
    });
    if (virtualMeta.lang === 'hindi') {
      params.set('dubbing', 'Hindi');
    } else {
      params.set('country', 'United States');
    }

    const raw = await fetchJson<{ results?: RawMediaRow[]; pager?: unknown }>(
      `${API_BASE_V3}/movies/list/filter?${params.toString()}`
    );
    const mapped = (raw.results || []).map(mapMediaItem).filter((item) => item.id);
    const results = filterByLanguage(mapped, virtualMeta.lang);
    const payload: BrowseResponse = {
      results,
      pager: mapPager(raw.pager, results.length),
    };
    setCached(cacheKey, payload, 5 * 60 * 1000);
    return payload;
  }

  const raw = await fetchJson<{ results?: RawMediaRow[]; pager?: unknown }>(
    `${API_BASE_V3}/tranding/list?page=${page}&id=${encodeURIComponent(id)}`
  );
  const results = (raw.results || []).map(mapMediaItem).filter((item) => item.id);
  const payload: BrowseResponse = {
    results,
    pager: mapPager(raw.pager, results.length),
  };
  setCached(cacheKey, payload, 5 * 60 * 1000);
  return payload;
}

async function fetchDetail(mediaType: MediaType, id: string): Promise<MediaDetail | null> {
  const cacheKey = `detail:${mediaType}:${id}`;
  const cached = getCached<MediaDetail>(cacheKey);
  if (cached) return cached;

  await loadGenres().catch(() => []);
  const primary = await fetchJson<{ results?: RawMediaRow[] }>(
    `${API_BASE_V3}/${mediaType}/${encodeURIComponent(id)}`
  );
  let row = primary.results?.[0];

  if (!row) {
    const altType: MediaType = mediaType === 'movie' ? 'tv' : 'movie';
    const fallback = await fetchJson<{ results?: RawMediaRow[] }>(
      `${API_BASE_V3}/${altType}/${encodeURIComponent(id)}`
    ).catch(() => ({ results: [] }));
    row = fallback.results?.[0];
  }

  if (!row) return null;
  const detail = mapMediaDetail(row);
  setCached(cacheKey, detail, 30 * 60 * 1000);
  return detail;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));

// Baseline security headers (omit X-Frame-Options so preview iframes continue to work)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "object-src 'none'; base-uri 'self'; form-action 'self';"
  );

  // Strict same-origin / safe CORS reflection for API routes only
  if (req.path.startsWith('/api/')) {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (origin && host) {
      try {
        const parsedOrigin = new URL(origin);
        if (parsedOrigin.host === host) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
          res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
        }
      } catch {
        // Ignore malformed Origin header
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

// Zero-dependency GZIP compression for JSON/text API & static responses >= 1 KB
app.use((req, res, next) => {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!acceptEncoding.includes('gzip') || req.method === 'HEAD') {
    next();
    return;
  }

  const origJson = res.json.bind(res);
  res.json = (body: unknown) => {
    if (res.headersSent || res.getHeader('Content-Encoding')) {
      return origJson(body);
    }
    const serialized = JSON.stringify(body);
    if (!serialized || serialized.length < 1024) {
      return origJson(body);
    }
    const compressed = zlib.gzipSync(Buffer.from(serialized), { level: zlib.constants.Z_BEST_SPEED });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Length', String(compressed.length));
    return res.end(compressed);
  };
  next();
});

// Bounded in-memory rate limiter for /api/* (180 req/min per IP, skips /api/health)
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQ = 180;
const RATE_LIMIT_MAX_IPS = 1000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

app.use('/api', (req, res, next) => {
  if (req.path === '/health') {
    next();
    return;
  }
  const now = Date.now();
  const key = req.ip || 'unknown';
  let bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    if (rateBuckets.size >= RATE_LIMIT_MAX_IPS) {
      for (const [ip, b] of rateBuckets) {
        if (now > b.resetAt) rateBuckets.delete(ip);
      }
      if (rateBuckets.size >= RATE_LIMIT_MAX_IPS) {
        const oldest = rateBuckets.keys().next().value;
        if (oldest !== undefined) rateBuckets.delete(oldest);
      }
    }
    bucket = { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateBuckets.set(key, bucket);
    next();
    return;
  }
  bucket.count += 1;
  if (bucket.count > RATE_LIMIT_MAX_REQ) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    res.setHeader('Cache-Control', 'no-store');
    res.status(429).json({ error: 'Too many requests. Please slow down and try again.' });
    return;
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  const rssMB = Math.round(process.memoryUsage().rss / (1024 * 1024));
  res.json({
    status: 'ok',
    uptime: Math.round(process.uptime()),
    memoryMB: rssMB,
    cacheEntries: cache.size,
    servers: ['vidsrcwork', 'videasy'],
  });
});

interface HostHealth {
  ok: boolean;
  status: number;
  latencyMs: number;
  checkedAt: number;
}

type ServerId = 'vidsrcwork' | 'videasy';

const SERVER_ORDER: ServerId[] = ['vidsrcwork', 'videasy'];

const SERVER_PROBE_URLS: Record<ServerId, string> = {
  vidsrcwork: 'https://vidsrc.work/embed/movie/550',
  videasy: 'https://player.videasy.org/movie/550?color=0ea5e9&overlay=true',
};

const serverHealthMap: Record<ServerId, HostHealth> = {
  vidsrcwork: { ok: true, status: 200, latencyMs: 0, checkedAt: 0 },
  videasy: { ok: true, status: 200, latencyMs: 0, checkedAt: 0 },
};

let healthProbeInFlight = false;
let vidsrcApiLastCheckedAt = 0;
let vidsrcApiHealthy = false;
let vidsrcApiStatus = 0;

async function probeVidsrcApi(): Promise<{ ok: boolean; status: number }> {
  const now = Date.now();
  if (now - vidsrcApiLastCheckedAt < 5 * 60 * 1000) {
    return { ok: vidsrcApiHealthy, status: vidsrcApiStatus };
  }
  vidsrcApiLastCheckedAt = now;
  try {
    const r = await fetch('https://vidsrc.work/api/scrape?id=550&type=movie', {
      method: 'GET',
      headers: {
        'User-Agent': REQUEST_HEADERS['User-Agent'],
        Referer: 'https://vidsrc.work/embed/movie/550',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) {
      vidsrcApiHealthy = false;
      vidsrcApiStatus = r.status;
      return { ok: false, status: r.status };
    }
    const data = (await r.json().catch(() => null)) as {
      success?: boolean;
      sources?: unknown[];
      error?: string;
    } | null;
    const hasSources = Boolean(data?.success && Array.isArray(data.sources) && data.sources.length > 0);
    vidsrcApiHealthy = hasSources;
    vidsrcApiStatus = hasSources ? 200 : /403/.test(String(data?.error || '')) ? 403 : 502;
    return { ok: vidsrcApiHealthy, status: vidsrcApiStatus };
  } catch {
    vidsrcApiHealthy = false;
    vidsrcApiStatus = 0;
    return { ok: false, status: 0 };
  }
}

async function probeHost(id: ServerId, url: string): Promise<HostHealth> {
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': REQUEST_HEADERS['User-Agent'] },
      signal: AbortSignal.timeout(2500),
    });
    const htmlOk = r.status >= 200 && r.status < 400;
    // Cancel body immediately to save bandwidth
    r.body?.cancel?.().catch(() => {});
    if (id === 'vidsrcwork' && htmlOk) {
      const apiHealth = await probeVidsrcApi();
      return {
        ok: apiHealth.ok,
        status: apiHealth.ok ? r.status : apiHealth.status || 502,
        latencyMs: Date.now() - t0,
        checkedAt: Date.now(),
      };
    }
    return { ok: htmlOk, status: r.status, latencyMs: Date.now() - t0, checkedAt: Date.now() };
  } catch {
    return { ok: false, status: 0, latencyMs: Date.now() - t0, checkedAt: Date.now() };
  }
}

function getFastestHealthyServerId(): ServerId {
  // Prefer VidSrc HD as Server 1 because Videasy runs a heavy client-side WASM PoW challenge.
  if (serverHealthMap.vidsrcwork.ok) return 'vidsrcwork';
  const healthy = SERVER_ORDER.filter((id) => serverHealthMap[id].ok);
  if (healthy.length === 0) return 'vidsrcwork';
  const probed = healthy.filter((id) => serverHealthMap[id].checkedAt > 0);
  if (probed.length === 0) return healthy[0];
  return probed.sort((a, b) => serverHealthMap[a].latencyMs - serverHealthMap[b].latencyMs)[0];
}

function refreshEmbedHealthInBackground(): void {
  const now = Date.now();
  if (healthProbeInFlight) return;
  if (SERVER_ORDER.every((id) => now - serverHealthMap[id].checkedAt < 60_000)) return;
  healthProbeInFlight = true;
  Promise.all(SERVER_ORDER.map(async (id) => [id, await probeHost(id, SERVER_PROBE_URLS[id])] as const))
    .then((results) => {
      for (const [id, health] of results) {
        serverHealthMap[id] = health;
      }
    })
    .finally(() => {
      healthProbeInFlight = false;
    });
}

app.get('/api/netmirror/stream-health', async (_req, res) => {
  if (SERVER_ORDER.some((id) => Date.now() - serverHealthMap[id].checkedAt > 30_000)) {
    const results = await Promise.all(
      SERVER_ORDER.map(async (id) => [id, await probeHost(id, SERVER_PROBE_URLS[id])] as const)
    );
    for (const [id, health] of results) {
      serverHealthMap[id] = health;
    }
  }
  res.setHeader('Cache-Control', 'public, max-age=15');
  res.json({
    ...serverHealthMap,
    recommended: getFastestHealthyServerId(),
  });
});

app.get('/api/netmirror/genres', async (_req, res) => {
  try {
    const genres = await loadGenres();
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.json({ genres });
  } catch {
    const stale = getStaleFallback<GenreItem[]>('genres');
    if (stale) {
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json({ genres: stale });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Unable to load genres right now.' });
  }
});

app.get('/api/netmirror/home', async (_req, res) => {
  try {
    const cached = getCached<HomeCatalogResponse>('home');
    if (cached) {
      res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
      res.json(cached);
      return;
    }

    const genres = await loadGenres().catch(() => [] as GenreItem[]);

    const [catalogProbe, ...collectionResponses] = await Promise.all([
      fetchJson<{ pager?: { total_results?: number } }>(
        `${API_BASE_V3}/movies/list/filter?page=0`
      ).catch(() => ({ pager: { total_results: 120548 } })),
      ...CURATED_COLLECTION_META.map((meta) =>
        fetchCollection(meta.id, 0).catch(() => ({
          results: [],
          pager: { currentPage: 0, itemsPerPage: 12, totalPages: 0, totalResults: 0 },
        }))
      ),
    ]);

    const collections: CuratedCollection[] = CURATED_COLLECTION_META.map((meta, idx) => ({
      id: meta.id,
      title: meta.title,
      subtitle: meta.subtitle,
      items: collectionResponses[idx]?.results || [],
      totalResults: collectionResponses[idx]?.pager.totalResults || 0,
    })).filter((c) => c.items.length > 0);

    // Pick a high-signal featured item (prefer one with description & trailer)
    const trendingItems = collections[0]?.items || [];
    let featured: MediaDetail | null = null;
    for (const candidate of trendingItems.slice(0, 4)) {
      const detail = await fetchDetail(candidate.mediaType, candidate.id).catch(() => null);
      if (detail) {
        featured = detail;
        if (detail.description && detail.description !== 'No synopsis available for this title yet.') {
          break;
        }
      }
    }

    const payload: HomeCatalogResponse = {
      featured,
      collections,
      genres,
      totalCatalogCount: Number(catalogProbe.pager?.total_results || 120548),
    };

    setCached('home', payload, 5 * 60 * 1000);
    res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
    res.json(payload);
  } catch {
    const stale = getStaleFallback<HomeCatalogResponse>('home');
    if (stale) {
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json(stale);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Failed to load catalog home.' });
  }
});

app.get('/api/netmirror/trending', async (req, res) => {
  try {
    const typeParam = String(req.query.type || 'all').toLowerCase();
    const filterType: 'all' | 'movie' | 'tv' =
      typeParam === 'movie' || typeParam === 'tv' ? typeParam : 'all';
    const cacheKey = `trending:${filterType}`;
    const cached = getCached<CuratedCollection>(cacheKey);
    if (cached) {
      res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
      res.json(cached);
      return;
    }

    const [page0, page1] = await Promise.all([
      fetchCollection('11', 0),
      fetchCollection('11', 1).catch(() => ({
        results: [] as MediaItem[],
        pager: { currentPage: 1, itemsPerPage: 12, totalPages: 1, totalResults: 0 },
      })),
    ]);

    const seen = new Set<string>();
    const combined: MediaItem[] = [];
    for (const item of [...page0.results, ...page1.results]) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      if (filterType === 'all' || item.mediaType === filterType) {
        combined.push(item);
      }
    }

    const payload: CuratedCollection = {
      id: '11',
      title: 'Trending Now',
      subtitle: 'Most popular movies and web series streaming right now',
      items: combined,
      totalResults: page0.pager.totalResults || combined.length,
    };

    setCached(cacheKey, payload, 5 * 60 * 1000);
    res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
    res.json(payload);
  } catch {
    const typeParam = String(req.query.type || 'all').toLowerCase();
    const filterType = typeParam === 'movie' || typeParam === 'tv' ? typeParam : 'all';
    const stale = getStaleFallback<CuratedCollection>(`trending:${filterType}`);
    if (stale) {
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json(stale);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Failed to load Trending Now collection.' });
  }
});

app.get('/api/netmirror/collection/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const page = Math.max(0, Number(req.query.page || 0));
    const data = await fetchCollection(id, page);
    res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=300');
    res.json(data);
  } catch {
    const page = Math.max(0, Number(req.query.page || 0));
    const stale = getStaleFallback<BrowseResponse>(`collection:${req.params.id}:${page}`);
    if (stale) {
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json(stale);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Failed to load collection.' });
  }
});

app.get('/api/netmirror/browse', async (req, res) => {
  try {
    const page = Math.max(0, Number(req.query.page || 0));
    const params = new URLSearchParams();
    params.set('page', String(page));

    const type = String(req.query.type || '');
    if (type === '1' || type === '2') {
      params.set('type', type);
    }

    const genreId = String(req.query.genreId || '').trim();
    if (genreId) {
      params.append('genre_ids[]', genreId);
    }

    const platform = String(req.query.platform || '').trim();
    if (platform) {
      params.set('platform', platform);
    }

    const dubbing = String(req.query.dubbing || '').trim();
    const country = String(req.query.country || '').trim();
    if (dubbing === 'English' && !country) {
      params.set('country', 'United States');
    } else {
      if (dubbing) {
        params.set('dubbing', dubbing);
      }
      if (country) {
        params.set('country', country);
      }
    }

    const sortBy = String(req.query.sortBy || 'date').trim();
    if (sortBy === 'date' || sortBy === 'created' || sortBy === 'rating') {
      params.set('sort_by', sortBy);
    }

    const browseCacheKey = `browse:${params.toString()}:${dubbing}`;
    const cached = getCached<BrowseResponse>(browseCacheKey);
    if (cached) {
      res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=300');
      res.json(cached);
      return;
    }

    await loadGenres().catch(() => []);
    const raw = await fetchJson<{ results?: RawMediaRow[]; pager?: unknown }>(
      `${API_BASE_V3}/movies/list/filter?${params.toString()}`
    );
    let results = (raw.results || []).map(mapMediaItem).filter((item) => item.id);
    if (dubbing === 'Hindi') {
      results = filterByLanguage(results, 'hindi');
    } else if (dubbing === 'English') {
      results = filterByLanguage(results, 'english');
    }
    const payload: BrowseResponse = {
      results,
      pager: mapPager(raw.pager, results.length),
    };
    setCached(browseCacheKey, payload, 3 * 60 * 1000);
    res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=300');
    res.json(payload);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Failed to browse catalog.' });
  }
});

app.get('/api/netmirror/suggest', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 120);
    if (!q) {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({ results: [] });
      return;
    }
    const cacheKey = `suggest:${q.toLowerCase()}`;
    const cached = getCached<{ results: MediaItem[] }>(cacheKey);
    if (cached) {
      res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
      res.json(cached);
      return;
    }
    await loadGenres().catch(() => []);
    const raw = await fetchJson<{ results?: RawMediaRow[] }>(
      `${API_BASE_V4}/suggest.php?q=${encodeURIComponent(q)}&p=12`,
      6000
    );
    const results = (raw.results || []).map(mapMediaItem).filter((item) => item.id);
    const payload = { results };
    setCached(cacheKey, payload, 2 * 60 * 1000);
    res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
    res.json(payload);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Search suggestion failed.' });
  }
});

app.get('/api/netmirror/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 120);
    const page = Math.max(0, Number(req.query.page || 0));
    const type = String(req.query.type || '').trim();
    if (!q) {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({
        results: [],
        pager: { currentPage: 0, itemsPerPage: 30, totalPages: 0, totalResults: 0 },
      });
      return;
    }

    const validType = type === '1' || type === '2' ? type : '';
    const cacheKey = `search:${q.toLowerCase()}:${page}:${validType}`;
    const cached = getCached<BrowseResponse>(cacheKey);
    if (cached) {
      res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
      res.json(cached);
      return;
    }

    await loadGenres().catch(() => []);
    const encodedQuery = encodeURIComponent(q.replace(/\//g, '--slash--'));
    const params = new URLSearchParams({ page: String(page), p: '12' });
    if (validType) {
      params.set('type', validType);
    }

    const raw = await fetchJson<{ results?: RawMediaRow[]; pager?: unknown }>(
      `${API_BASE_V4}/api/search2/${encodedQuery}?${params.toString()}`,
      7000
    );
    const results = (raw.results || []).map(mapMediaItem).filter((item) => item.id);
    const payload: BrowseResponse = {
      results,
      pager: mapPager(raw.pager, results.length),
    };
    setCached(cacheKey, payload, 2 * 60 * 1000);
    res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=300');
    res.json(payload);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Search failed.' });
  }
});

app.get('/api/netmirror/detail/:mediaType/:id', async (req, res) => {
  try {
    const mediaType: MediaType = req.params.mediaType === 'tv' ? 'tv' : 'movie';
    const { id } = req.params;
    const detailCacheKey = `detail-resp:${mediaType}:${id}`;
    const cached = getCached<{ detail: MediaDetail; related: MediaItem[] }>(detailCacheKey);
    if (cached) {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
      res.json(cached);
      return;
    }

    const [detail, relatedRaw] = await Promise.all([
      fetchDetail(mediaType, id),
      fetchJson<{ results?: RawMediaRow[] }>(
        `${API_BASE_V4}/api/related/${encodeURIComponent(id)}?page=0`
      ).catch(() => ({ results: [] })),
    ]);

    if (!detail) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).json({ error: 'Title not found in catalog.' });
      return;
    }

    let related = (relatedRaw.results || [])
      .map(mapMediaItem)
      .filter((item) => item.id && item.id !== id)
      .slice(0, 12);

    // Smart fallback when upstream related is empty: pull matching genre or collection titles
    if (related.length === 0) {
      const fallbackParams = new URLSearchParams({
        page: '0',
        type: detail.mediaType === 'tv' ? '2' : '1',
      });
      if (detail.genreIds[0]) {
        fallbackParams.append('genre_ids[]', detail.genreIds[0]);
      }
      const fallbackRaw = await fetchJson<{ results?: RawMediaRow[] }>(
        `${API_BASE_V3}/movies/list/filter?${fallbackParams.toString()}`
      ).catch(() => ({ results: [] }));
      related = (fallbackRaw.results || [])
        .map(mapMediaItem)
        .filter((item) => item.id && item.id !== id)
        .slice(0, 8);
    }

    const payload = { detail, related };
    setCached(detailCacheKey, payload, 20 * 60 * 1000);
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.json(payload);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Failed to fetch title details.' });
  }
});

// Circuit breaker: skip slow dead CDN probes while hakunaymatata returns 429/403
let directCdnCooldownUntil = 0;

async function resolveAoneroomStreams(
  subjectId: string,
  mediaType: MediaType,
  se: number,
  ep: number
): Promise<{
  directStreams: Array<{ resolution: string; url: string; format: string; size?: string }>;
  subtitles: Array<{ lan: string; lanName: string; url: string }>;
}> {
  if (!subjectId) return { directStreams: [], subtitles: [] };
  if (Date.now() < directCdnCooldownUntil) {
    return { directStreams: [], subtitles: [] };
  }
  const cacheKey = `aoneroom:${subjectId}:${mediaType}:${se}:${ep}`;
  const cached = getCached<{
    directStreams: Array<{ resolution: string; url: string; format: string; size?: string }>;
    subtitles: Array<{ lan: string; lanName: string; url: string }>;
  }>(cacheKey);
  if (cached) return cached;

  try {
    const detRes = await fetch(
      `https://h5.aoneroom.com/wefeed-h5-bff/web/subject/detail?subjectId=${encodeURIComponent(subjectId)}`,
      {
        headers: {
          ...REQUEST_HEADERS,
          Origin: 'https://h5.aoneroom.com',
          Referer: 'https://h5.aoneroom.com/',
        },
        signal: AbortSignal.timeout(1200),
      }
    );
    if (!detRes.ok) {
      const empty = { directStreams: [], subtitles: [] };
      setCached(cacheKey, empty, 30 * 60 * 1000);
      return empty;
    }
    const det = (await detRes.json()) as {
      data?: { subject?: { detailPath?: string } };
    };

    const dp = det.data?.subject?.detailPath || '';
    if (!dp) {
      const empty = { directStreams: [], subtitles: [] };
      setCached(cacheKey, empty, 30 * 60 * 1000);
      return empty;
    }

    const targetSe = mediaType === 'movie' ? 0 : se;
    const targetEp = mediaType === 'movie' ? 0 : ep;
    const headers = {
      ...REQUEST_HEADERS,
      Referer: `https://h5.aoneroom.com/spa/videoPlayPage/movies/${dp}?id=${encodeURIComponent(subjectId)}&type=/movie/detail`,
      Origin: 'https://h5.aoneroom.com',
      'X-Client-Info': JSON.stringify({ timezone: 'Asia/Kolkata' }),
    };

    const [playRes, dlRes] = await Promise.all([
      fetch(
        `https://h5.aoneroom.com/wefeed-h5-bff/web/subject/play?subjectId=${encodeURIComponent(subjectId)}&se=${targetSe}&ep=${targetEp}&detail_path=${encodeURIComponent(dp)}`,
        { headers, signal: AbortSignal.timeout(1400) }
      )
        .then((r) => {
          if (r.status === 403 || r.status === 429) {
            directCdnCooldownUntil = Date.now() + 30 * 60 * 1000;
            return null;
          }
          return r.ok ? r.json() : null;
        })
        .catch(() => null),
      fetch(
        `https://h5.aoneroom.com/wefeed-h5-bff/web/subject/download?subjectId=${encodeURIComponent(subjectId)}&se=${targetSe}&ep=${targetEp}&detail_path=${encodeURIComponent(dp)}`,
        { headers, signal: AbortSignal.timeout(1400) }
      )
        .then((r) => {
          if (r.status === 403 || r.status === 429) {
            directCdnCooldownUntil = Date.now() + 30 * 60 * 1000;
            return null;
          }
          return r.ok ? r.json() : null;
        })
        .catch(() => null),
    ]);

    const rawStreams: Array<{ url?: string; resolutions?: string; resolution?: string; format?: string; size?: string }> =
      (playRes?.data?.streams?.length ? playRes.data.streams : dlRes?.data?.downloads) || [];
    const seenUrls = new Set<string>();
    const candidateStreams = rawStreams
      .filter((s) => {
        if (!s.url || seenUrls.has(s.url)) return false;
        seenUrls.add(s.url);
        return true;
      })
      .map((s) => ({
        resolution: String(s.resolutions || s.resolution || 'HD'),
        url: String(s.url),
        format: String(s.format || 'MP4'),
        size: s.size ? String(s.size) : undefined,
      }))
      .sort((a, b) => Number(b.resolution) - Number(a.resolution));

    // Only expose Direct HD streams that actually return playable video (skip 429 / 403 HTML errors)
    const directStreams: typeof candidateStreams = [];
    if (candidateStreams.length > 0) {
      const checks = await Promise.all(
        candidateStreams.slice(0, 3).map(async (s) => {
          try {
            const probe = await fetch(s.url, {
              method: 'GET',
              headers: {
                'User-Agent': REQUEST_HEADERS['User-Agent'],
                Referer: 'https://h5.aoneroom.com/',
                Range: 'bytes=0-1',
              },
              signal: AbortSignal.timeout(1200),
            });
            const ct = probe.headers.get('content-type') || '';
            if (probe.status === 429 || probe.status === 403) {
              directCdnCooldownUntil = Date.now() + 15 * 60 * 1000;
              return null;
            }
            const ok = (probe.status === 200 || probe.status === 206) && /video|octet-stream/i.test(ct);
            return ok ? s : null;
          } catch {
            return null;
          }
        })
      );
      for (const item of checks) {
        if (item) directStreams.push(item);
      }
    }

    const rawCaptions: Array<{ lan?: string; lanName?: string; url?: string }> =
      dlRes?.data?.captions || [];
    const subtitles = rawCaptions
      .filter((c) => Boolean(c.url && c.lan))
      .slice(0, 10)
      .map((c) => ({
        lan: String(c.lan),
        lanName: String(c.lanName || c.lan),
        url: `/api/netmirror/subtitle?url=${encodeURIComponent(String(c.url))}`,
      }));

    const result = { directStreams, subtitles };
    setCached(cacheKey, result, 10 * 60 * 1000);
    return result;
  } catch {
    return { directStreams: [], subtitles: [] };
  }
}

async function resolveVidsrcDirectStreams(
  tmdbId: string,
  mediaType: 'movie' | 'tv',
  season: number,
  episode: number
): Promise<{
  directStreams: Array<{ resolution: string; url: string; format: string; size?: string }>;
  subtitles: Array<{ lan: string; lanName: string; url: string }>;
}> {
  if (!tmdbId || !/^\d+$/.test(tmdbId)) {
    return { directStreams: [], subtitles: [] };
  }
  const cacheKey = `vidsrc-direct:${mediaType}:${tmdbId}:${season}:${episode}`;
  const cached = getCached<{
    directStreams: Array<{ resolution: string; url: string; format: string; size?: string }>;
    subtitles: Array<{ lan: string; lanName: string; url: string }>;
  }>(cacheKey);
  if (cached) return cached;

  try {
    const qs =
      mediaType === 'tv'
        ? `id=${encodeURIComponent(tmdbId)}&type=tv&season=${season}&episode=${episode}`
        : `id=${encodeURIComponent(tmdbId)}&type=movie`;
    const referer =
      mediaType === 'tv'
        ? `https://vidsrc.work/embed/tv/${encodeURIComponent(tmdbId)}/${season}/${episode}`
        : `https://vidsrc.work/embed/movie/${encodeURIComponent(tmdbId)}`;
    const r = await fetch(`https://vidsrc.work/api/scrape?${qs}`, {
      method: 'GET',
      headers: {
        'User-Agent': REQUEST_HEADERS['User-Agent'],
        Referer: referer,
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) {
      return { directStreams: [], subtitles: [] };
    }
    const data = (await r.json().catch(() => null)) as {
      success?: boolean;
      sources?: Array<{
        url?: string;
        rawUrl?: string;
        quality?: string;
        qualityKey?: string;
        type?: string;
        name?: string;
      }>;
      subtitles?: Array<{ url?: string; language?: string; lang?: string; label?: string }>;
    } | null;

    if (!data?.success || !Array.isArray(data.sources) || data.sources.length === 0) {
      const empty = { directStreams: [], subtitles: [] };
      setCached(cacheKey, empty, 2 * 60 * 1000);
      return empty;
    }

    const directStreams = data.sources
      .map((s) => {
        // Prefer rawUrl (direct CDN with ACAO: * and 206 support) because api.youplex.site/proxy returns 403 for non-youplex origins.
        const raw = typeof s?.rawUrl === 'string' && /^https:\/\//i.test(s.rawUrl) ? s.rawUrl : '';
        const fallback = typeof s?.url === 'string' && /^https:\/\//i.test(s.url) ? s.url : '';
        const chosenUrl = raw || fallback;
        if (!chosenUrl) return null;
        const qNum = String(s.qualityKey || s.quality || '').replace(/[^\d]/g, '');
        const resolution = qNum ? `${qNum}p` : String(s.quality || '1080p');
        const fmt = String(s.type || '').toLowerCase() === 'hls' ? 'hls' : 'mp4';
        return {
          resolution,
          url: chosenUrl,
          format: fmt,
        };
      })
      .filter((item): item is { resolution: string; url: string; format: string } => Boolean(item));

    const seenSub = new Set<string>();
    const subtitles = (Array.isArray(data.subtitles) ? data.subtitles : [])
      .filter((c) => typeof c?.url === 'string' && /^https:\/\//i.test(c.url))
      .slice(0, 12)
      .reduce<Array<{ lan: string; lanName: string; url: string }>>((acc, c) => {
        const lan = String(c.language || 'en').slice(0, 8);
        const lanName = String(c.label || c.lang || lan);
        if (seenSub.has(lanName)) return acc;
        seenSub.add(lanName);
        acc.push({
          lan,
          lanName,
          url: `/api/netmirror/subtitle?url=${encodeURIComponent(String(c.url))}`,
        });
        return acc;
      }, []);

    const result = { directStreams, subtitles };
    setCached(cacheKey, result, directStreams.length > 0 ? 15 * 60 * 1000 : 2 * 60 * 1000);
    return result;
  } catch {
    return { directStreams: [], subtitles: [] };
  }
}

// Same-origin Range streaming proxy for Direct HD MP4 streams.
// Strips Referer/Origin headers (CDNs like hakunaymatata return 429 when Referer is sent).
app.get('/api/netmirror/direct-stream', async (req, res) => {
  const controller = new AbortController();
  const onClose = () => controller.abort();
  res.on('close', onClose);
  try {
    const rawUrl = String(req.query.url || '').trim();
    if (!isSafePublicHttpsUrl(rawUrl)) {
      res.status(400).send('Invalid stream URL');
      return;
    }
    const headers: Record<string, string> = {
      'User-Agent': REQUEST_HEADERS['User-Agent'],
    };
    if (req.headers.range) {
      headers.Range = String(req.headers.range);
    }
    const upstream = await fetch(rawUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status).send('Direct stream unavailable');
      return;
    }
    const ct = upstream.headers.get('content-type') || 'video/mp4';
    res.setHeader('Content-Type', ct);
    const cl = upstream.headers.get('content-length');
    if (cl) res.setHeader('Content-Length', cl);
    const cr = upstream.headers.get('content-range');
    if (cr) res.setHeader('Content-Range', cr);
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.status(upstream.status);
    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      res.on('close', () => {
        if (!nodeStream.destroyed) nodeStream.destroy();
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      nodeStream.pipe(res);
      return;
    }
    res.end();
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return;
    if (!res.headersSent) {
      res.status(502).send('Direct stream proxy error');
    }
  } finally {
    res.off('close', onClose);
  }
});

app.get('/api/netmirror/subtitle', async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '').trim();
    if (!isSafePublicHttpsUrl(rawUrl)) {
      res.status(400).send('Invalid subtitle URL');
      return;
    }
    const r = await fetch(rawUrl, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) {
      res.status(502).send('Subtitle unavailable');
      return;
    }
    const srt = await r.text();
    if (srt.length > 2_000_000) {
      res.status(413).send('Subtitle too large');
      return;
    }
    const vtt =
      'WEBVTT\n\n' +
      srt
        .replace(/\r\n/g, '\n')
        .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(vtt);
  } catch {
    res.status(502).send('Subtitle conversion failed');
  }
});

app.get('/api/netmirror/hls-proxy', async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '').trim();
    if (!isSafePublicHttpsUrl(rawUrl)) {
      res.status(400).send('Invalid stream URL');
      return;
    }

    const parsedOrigin = new URL(rawUrl).origin;
    const headers: Record<string, string> = {
      'User-Agent': REQUEST_HEADERS['User-Agent'],
      Referer: `${parsedOrigin}/`,
      Origin: parsedOrigin,
    };
    if (req.headers.range) {
      headers.Range = String(req.headers.range);
    }

    const upstream = await fetch(rawUrl, {
      headers,
      signal: AbortSignal.timeout(12000),
    });

    if (!upstream.ok) {
      res.status(upstream.status).send('Upstream stream unavailable');
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    const isLikelyPlaylist =
      /mpegurl|m3u8|text\/plain|application\/json|javascript/i.test(contentType) ||
      /\.m3u8(\?|$)/i.test(rawUrl) ||
      /\/cdn\/.*?\.(js|json)(\?|$)/i.test(rawUrl);

    if (isLikelyPlaylist) {
      const text = await upstream.text();
      if (text.trimStart().startsWith('#EXTM3U')) {
        const makeProxyUrl = (target: string) => {
          const abs = new URL(target, rawUrl).href;
          return `/api/netmirror/hls-proxy?url=${encodeURIComponent(abs)}`;
        };

        const rewritten = text
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${makeProxyUrl(uri)}"`);
            }
            return makeProxyUrl(trimmed);
          })
          .join('\n');

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(rewritten);
        return;
      }

      res.setHeader('Content-Type', contentType || 'application/octet-stream');
      res.send(Buffer.from(text));
      return;
    }

    // Stream binary video segments directly without buffering whole files in memory
    if (contentType) res.setHeader('Content-Type', contentType);
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    const acceptRanges = upstream.headers.get('accept-ranges');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.status(upstream.status);

    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      res.on('close', () => {
        if (!nodeStream.destroyed) nodeStream.destroy();
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      nodeStream.pipe(res);
      return;
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch {
    if (!res.headersSent) {
      res.status(502).send('HLS proxy error');
    }
  }
});

const SUPPORTED_STREAM_LANGS = [
  'hi',
  'en',
  'ja',
  'orig',
  'ta',
  'te',
  'ml',
  'kn',
  'ko',
  'es',
  'fr',
  'de',
  'zh',
  'ar',
  'pt',
  'ru',
] as const;
type SupportedStreamLang = (typeof SUPPORTED_STREAM_LANGS)[number];

const LANG_MATCH_TERMS: Record<SupportedStreamLang, string[]> = {
  hi: ['hindi', 'hi'],
  en: ['english', 'engllish', 'en'],
  ja: ['japanese', 'japan', 'jpn', 'ja'],
  orig: [],
  ta: ['tamil', 'ta'],
  te: ['telugu', 'te'],
  ml: ['malayalam', 'ml'],
  kn: ['kannada', 'kn'],
  ko: ['korean', 'kor', 'ko'],
  es: ['spanish', 'esp', 'es'],
  fr: ['french', 'fra', 'fr'],
  de: ['german', 'deu', 'de'],
  zh: ['chinese', 'mandarin', 'zh'],
  ar: ['arabic', 'ara', 'ar'],
  pt: ['portuguese', 'por', 'pt'],
  ru: ['russian', 'rus', 'ru'],
};

const LANG_LABELS: Record<SupportedStreamLang, string> = {
  hi: 'Hindi',
  en: 'English',
  ja: 'Japanese',
  orig: 'Original',
  ta: 'Tamil',
  te: 'Telugu',
  ml: 'Malayalam',
  kn: 'Kannada',
  ko: 'Korean',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  zh: 'Chinese',
  ar: 'Arabic',
  pt: 'Portuguese',
  ru: 'Russian',
};

const KNOWN_DUB_TAG_RE = /\[(hindi|english|engllish|tamil|telugu|malayalam|kannada|indonesian|spanish|french|korean|japanese|russian|portuguese|arabic|chinese|dubbed|sub|dual)[^\]]*\]/i;

function normalizeStreamLang(raw: unknown): SupportedStreamLang {
  const val = String(raw || 'hi').toLowerCase();
  return (SUPPORTED_STREAM_LANGS as readonly string[]).includes(val)
    ? (val as SupportedStreamLang)
    : 'hi';
}

app.get('/api/netmirror/stream', async (req, res) => {
  try {
    const id = String(req.query.id || '').trim();
    const mediaType: MediaType = req.query.mediaType === 'tv' ? 'tv' : 'movie';
    const se = Math.max(1, Number(req.query.se || 1));
    const ep = Math.max(1, Number(req.query.ep || 1));
    const lang = normalizeStreamLang(req.query.lang);
    let tmdbId = String(req.query.tmdbId || '').trim();
    let subjectId = String(req.query.subjectId || '').trim();
    let titleQuery = String(req.query.title || '').trim();
    let countryQuery = '';

    refreshEmbedHealthInBackground();
    const streamCacheKey = `stream-resp-v13:${mediaType}:${id}:${tmdbId}:${se}:${ep}:${lang}`;
    const cachedResp = getCached<Record<string, unknown>>(streamCacheKey);
    if (cachedResp) {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
      res.json(cachedResp);
      return;
    }

    const preCleanBase = titleQuery
      .replace(/\[.*?\]/g, '')
      .replace(/\(20\d{2}\)/g, '')
      .replace(/\bS\d+(-S\d+)?\b/gi, '')
      .replace(/\bSeason\s*\d+\b/gi, '')
      .replace(/\b(Hindi|Tamil|Telugu|Malayalam|Kannada|English|Japanese)\s*Dubbed\b/gi, '')
      .replace(/\.+$/g, '')
      .trim();

    const preSibKey = preCleanBase ? `sibs:${mediaType}:${preCleanBase.toLowerCase()}` : '';
    const cachedPreSibs = preSibKey
      ? getCached<{ results?: Array<{ id?: string | number; title?: string; media_type?: string; country?: string }> }>(preSibKey)
      : null;

    // Fetch detail immediately (11-65ms); run cached/tight-timeout sibling lookup in parallel only when needed
    const [detail, preSibSearch] = await Promise.all([
      id ? fetchDetail(mediaType, id).catch(() => null) : Promise.resolve(null),
      cachedPreSibs
        ? Promise.resolve(cachedPreSibs)
        : preCleanBase
          ? fetchJson<{
              results?: Array<{ id?: string | number; title?: string; media_type?: string; country?: string }>;
            }>(
              `${API_BASE_V4}/api/search2/${encodeURIComponent(preCleanBase.replace(/\//g, '--slash--'))}?page=0&p=12`,
              650
            )
              .then((r) => {
                setCached(preSibKey, r, 30 * 60 * 1000);
                return r;
              })
              .catch(() => ({ results: [] }))
          : Promise.resolve(null),
    ]);

    if (detail) {
      if (!tmdbId && detail.tmdbId) tmdbId = detail.tmdbId;
      if (!subjectId && detail.subjectId) subjectId = detail.subjectId;
      if (detail.title) titleQuery = detail.title;
      if (detail.country) countryQuery = detail.country;
    }

    const isJapanese = /japan/i.test(countryQuery) || /japanese|anime/i.test(titleQuery);
    const isEnglishOrigin =
      /united states|\busa\b|united kingdom|\buk\b|canada|australia|ireland|new zealand/i.test(
        countryQuery
      );

    const cleanBaseTitle = titleQuery
      .replace(/\[.*?\]/g, '')
      .replace(/\(20\d{2}\)/g, '')
      .replace(/\bS\d+(-S\d+)?\b/gi, '')
      .replace(/\bSeason\s*\d+\b/gi, '')
      .replace(/\b(Hindi|Tamil|Telugu|Malayalam|Kannada|English|Japanese)\s*Dubbed\b/gi, '')
      .replace(/\.+$/g, '')
      .trim();

    // Inspect siblings to detect ALL real available languages (Hindi, English, Japanese/Original, regional)
    const availableLangSet = new Set<SupportedStreamLang>(['orig']);
    if (isJapanese) availableLangSet.add('ja');
    if (isEnglishOrigin) availableLangSet.add('en');

    let dubbedSubjectId = subjectId;
    let resolvedLanguage: SupportedStreamLang =
      isJapanese && lang === 'ja' ? 'ja' : isEnglishOrigin && lang === 'en' ? 'en' : 'orig';
    let dubFound = lang === 'orig';

    const titleLower = titleQuery.toLowerCase();
    const titleHasDubTag = KNOWN_DUB_TAG_RE.test(titleQuery);
    for (const code of ['hi', 'en', 'ja', 'ta', 'te', 'ml', 'kn'] as const) {
      if (LANG_MATCH_TERMS[code].some((t) => t.length > 2 && titleLower.includes(`[${t}`))) {
        availableLangSet.add(code);
      }
    }

    if (cleanBaseTitle) {
      const sibKey = `sibs:${mediaType}:${cleanBaseTitle.toLowerCase()}`;
      const cachedSibs = getCached<{
        results?: Array<{ id?: string | number; title?: string; media_type?: string; country?: string }>;
      }>(sibKey);
      const sibSearch =
        preSibSearch && cleanBaseTitle.toLowerCase() === preCleanBase.toLowerCase()
          ? preSibSearch
          : cachedSibs
            ? cachedSibs
            : await fetchJson<{
                results?: Array<{ id?: string | number; title?: string; media_type?: string; country?: string }>;
              }>(
                `${API_BASE_V4}/api/search2/${encodeURIComponent(cleanBaseTitle.replace(/\//g, '--slash--'))}?page=0&p=12`,
                650
              )
                .then((r) => {
                  setCached(sibKey, r, 30 * 60 * 1000);
                  return r;
                })
                .catch(() => ({ results: [] }));

      const baseKey = cleanBaseTitle.toLowerCase().slice(0, Math.min(12, cleanBaseTitle.length));
      const siblings = (sibSearch.results || []).filter((r) => {
        const rTitle = String(r.title || '').toLowerCase();
        const sameType = normalizeMediaType(r.media_type) === mediaType;
        return sameType && rTitle.includes(baseKey);
      });

      const originalSibling = siblings.find((r) => !KNOWN_DUB_TAG_RE.test(String(r.title || '')));
      if (originalSibling && isJapanese) {
        availableLangSet.add('ja');
      }

      for (const sib of siblings) {
        const rt = String(sib.title || '').toLowerCase();
        for (const code of ['hi', 'en', 'ja', 'ta', 'te', 'ml', 'kn'] as const) {
          if (LANG_MATCH_TERMS[code].some((t) => t.length > 2 && rt.includes(t))) {
            availableLangSet.add(code);
          }
        }
      }

      let targetSibling: { id?: string | number; title?: string } | undefined;
      if (lang === 'orig' || (lang === 'ja' && isJapanese)) {
        // Prefer the untagged original release (e.g. "Suzume" for Japanese original)
        targetSibling =
          siblings.find((r) => {
            const rt = String(r.title || '').toLowerCase();
            return lang === 'ja' && /\[japanese/i.test(rt);
          }) ||
          originalSibling ||
          (!titleHasDubTag ? { id } : undefined);
        if (targetSibling) {
          resolvedLanguage = lang === 'ja' ? 'ja' : 'orig';
          dubFound = true;
        }
      } else {
        const desiredTerms = LANG_MATCH_TERMS[lang];
        const currentMatches = desiredTerms.some((t) => t.length > 2 && titleLower.includes(t));
        if (currentMatches) {
          resolvedLanguage = lang;
          dubFound = true;
        } else {
          targetSibling = siblings.find((r) => {
            const rt = String(r.title || '').toLowerCase();
            return desiredTerms.some((t) => t.length > 2 && rt.includes(t));
          });
          if (targetSibling) {
            resolvedLanguage = lang;
            dubFound = true;
          } else if (lang === 'en' && isEnglishOrigin) {
            // Original US/UK release IS English audio
            targetSibling = originalSibling || (!titleHasDubTag ? { id } : undefined);
            resolvedLanguage = 'en';
            dubFound = true;
          } else if (originalSibling) {
            // No dub exists for requested language -> automatically fall back to REAL original language
            targetSibling = originalSibling;
            resolvedLanguage = isJapanese ? 'ja' : isEnglishOrigin ? 'en' : 'orig';
            dubFound = false;
          }
        }
      }

      if (targetSibling?.id && String(targetSibling.id) !== id) {
        const sibDetail = await fetchDetail(mediaType, String(targetSibling.id)).catch(() => null);
        if (sibDetail?.subjectId) {
          dubbedSubjectId = sibDetail.subjectId;
          if (!tmdbId && sibDetail.tmdbId) tmdbId = sibDetail.tmdbId;
        }
      }
    }

    if (!tmdbId && cleanBaseTitle) {
      const suggest = await fetchJson<{ results?: Array<{ id?: string | number; media_type?: string }> }>(
        `${API_BASE_V4}/suggest.php?q=${encodeURIComponent(cleanBaseTitle)}&p=12`,
        4500
      ).catch(() => ({ results: [] }));
      const matched =
        suggest.results?.find((r) => normalizeMediaType(r.media_type) === mediaType) ||
        suggest.results?.[0];
      if (matched?.id) {
        tmdbId = String(matched.id);
      }

      if (!tmdbId) {
        const searchRaw = await fetchJson<{
          results?: Array<{ id?: string | number; tm_id?: string | number; media_type?: string }>;
        }>(
          `${API_BASE_V4}/api/search2/${encodeURIComponent(cleanBaseTitle.replace(/\//g, '--slash--'))}?page=0&p=12`,
          4500
        ).catch(() => ({ results: [] }));
        const sMatch =
          searchRaw.results?.find((r) => normalizeMediaType(r.media_type) === mediaType) ||
          searchRaw.results?.[0];
        if (sMatch?.tm_id) {
          tmdbId = String(sMatch.tm_id);
        } else if (sMatch?.id) {
          const fallbackDetail = await fetchDetail(
            normalizeMediaType(sMatch.media_type),
            String(sMatch.id)
          ).catch(() => null);
          if (fallbackDetail?.tmdbId) tmdbId = fallbackDetail.tmdbId;
          if (!dubbedSubjectId && fallbackDetail?.subjectId) dubbedSubjectId = fallbackDetail.subjectId;
        }
      }
    }

    // Non-blocking Direct HD / subtitle lookup: return cached value at 0ms and warm in background
    // so video opening is NEVER delayed by dead/rate-limited CDN probes.
    const emptyDirect = {
      directStreams: [] as Array<{ resolution: string; url: string; format: string; size?: string }>,
      subtitles: [] as Array<{ lan: string; lanName: string; url: string }>,
    };
    const primarySid = dubbedSubjectId || subjectId;
    const cachedAoneroom = primarySid
      ? getCached<typeof emptyDirect>(`aoneroom:${primarySid}:${mediaType}:${se}:${ep}`)
      : null;

    if (!cachedAoneroom && primarySid && Date.now() >= directCdnCooldownUntil) {
      void resolveAoneroomStreams(primarySid, mediaType, se, ep).catch(() => {});
    }

    let aoneroomResult = cachedAoneroom || emptyDirect;

    // Fast direct 1080p MP4 stream from VidSrc Echo API when cached Aoneroom streams are empty.
    if (aoneroomResult.directStreams.length === 0 && tmdbId) {
      const vidsrcDirect = await resolveVidsrcDirectStreams(tmdbId, mediaType, se, ep);
      if (vidsrcDirect.directStreams.length > 0) {
        aoneroomResult = {
          directStreams: vidsrcDirect.directStreams,
          subtitles:
            aoneroomResult.subtitles.length > 0
              ? aoneroomResult.subtitles
              : vidsrcDirect.subtitles,
        };
      }
    }

    const desiredTermsForSubs = LANG_MATCH_TERMS[resolvedLanguage];
    const sortedSubtitles = [...aoneroomResult.subtitles].sort((a, b) => {
      const score = (s: { lan: string; lanName: string }) => {
        const code = `${s.lan} ${s.lanName}`.toLowerCase();
        if (desiredTermsForSubs.some((t) => code.includes(t))) return 0;
        if (code.includes('hi') || code.includes('hindi')) return 1;
        if (code.includes('en') || code.includes('english')) return 2;
        if (code.includes('ja') || code.includes('japanese')) return 3;
        return 4;
      };
      return score(a) - score(b);
    });

    const encodedId = tmdbId ? encodeURIComponent(tmdbId) : '';
    const embedLang = lang === 'orig' ? (isJapanese ? 'ja' : 'en') : lang;

    // Guarantee Hindi, English, and Japanese are always included alongside detected dubs
    availableLangSet.add('hi');
    availableLangSet.add('en');
    availableLangSet.add('ja');
    const displayLanguages = Array.from(availableLangSet).map((c) => LANG_LABELS[c]);

    const recommendedServerId = getFastestHealthyServerId();

    // 2 ad-script-free, zero-XFO, sandbox-blocker-free embed servers ordered by speed & reliability.
    // VidSrc HD leads as Server 1 (zero WASM proof-of-work delay).
    const servers = tmdbId
      ? [
          {
            id: 'vidsrcwork',
            name: 'VidSrc HD',
            shortName: 'VidSrc HD',
            quality: 'Fast Clean HD',
            languages: displayLanguages,
            recommended: recommendedServerId === 'vidsrcwork',
            embedUrl:
              mediaType === 'tv'
                ? `https://vidsrc.work/embed/tv/${encodedId}/${se}/${ep}`
                : `https://vidsrc.work/embed/movie/${encodedId}`,
          },
          {
            id: 'videasy',
            name: 'Videasy HD',
            shortName: 'Videasy HD',
            quality: 'Backup Clean HD',
            languages: displayLanguages,
            recommended: recommendedServerId === 'videasy',
            embedUrl:
              mediaType === 'tv'
                ? `https://player.videasy.org/tv/${encodedId}/${se}/${ep}?color=0ea5e9&overlay=true&nextEpisode=true`
                : `https://player.videasy.org/movie/${encodedId}?color=0ea5e9&overlay=true`,
          },
        ]
      : [];

    if (servers.length === 0 && aoneroomResult.directStreams.length === 0) {
      res.status(404).json({ error: 'No streaming server available for this title.' });
      return;
    }

    const availableLanguages = Array.from(availableLangSet);
    const payload = {
      tmdbId,
      subjectId: dubbedSubjectId || subjectId,
      mediaType,
      season: se,
      episode: ep,
      language: lang,
      resolvedLanguage,
      dubFound,
      isJapanese,
      availableLanguages,
      directStreams: aoneroomResult.directStreams,
      subtitles: sortedSubtitles,
      servers,
    };

    const anyDegraded = (Object.values(serverHealthMap) as HostHealth[]).some((h) => !h.ok);
    setCached(streamCacheKey, payload, anyDegraded ? 2 * 60 * 1000 : 20 * 60 * 1000);
    res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=600');
    res.json(payload);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Failed to initialize streaming servers.' });
  }
});

app.all('/api/*', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).json({ error: 'API endpoint not found.' });
});

async function startServer() {
  const PORT = 3000;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) {
          next();
          return;
        }
        const patched = result.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR WebSocket disabled in middleware mode */'
        );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patched);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        immutable: true,
        maxAge: '1y',
      })
    );
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[Server Error]', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`NetMirror catalog server running on http://0.0.0.0:${PORT}`);
  });

  const shutdown = (signal: string) => {
    console.log(`[Server] Received ${signal}, draining connections...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Uncaught Exception]', err);
});

if (!process.env.VERCEL) {
  startServer();
} else {
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[Server Error]', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });
}

export default app;
