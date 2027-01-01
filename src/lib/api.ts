import type {
  BrowseFilters,
  BrowseResponse,
  CuratedCollection,
  GenreItem,
  HomeCatalogResponse,
  MediaDetail,
  MediaItem,
  MediaType,
  StreamLanguage,
  StreamResponse,
} from '../types/media';

const MAX_CLIENT_CACHE = 120;

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.size >= MAX_CLIENT_CACHE && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, value);
}

async function apiGet<T>(url: string, signal?: AbortSignal): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) {
        if (attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
          lastError = new Error(`Request failed (${res.status})`);
          continue;
        }
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Request failed (${res.status})`);
      }
      return (await res.json()) as T;
    } catch (err) {
      lastError = err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (isAbort || attempt === 1) {
        throw err;
      }
    }
  }
  throw lastError;
}

const CLIENT_TTL_MS = 10 * 60 * 1000;
const detailPromiseCache = new Map<
  string,
  { expiresAt: number; promise: Promise<{ detail: MediaDetail; related: MediaItem[] }> }
>();
const detailValueCache = new Map<
  string,
  { expiresAt: number; value: { detail: MediaDetail; related: MediaItem[] } }
>();
const streamPromiseCache = new Map<
  string,
  { expiresAt: number; promise: Promise<StreamResponse> }
>();
const streamValueCache = new Map<
  string,
  { expiresAt: number; value: StreamResponse }
>();

export function getCachedDetail(
  mediaType: MediaType,
  id: string
): { detail: MediaDetail; related: MediaItem[] } | null {
  const key = `${mediaType}:${id}`;
  const entry = detailValueCache.get(key);
  if (entry && Date.now() < entry.expiresAt) {
    return entry.value;
  }
  return null;
}

export function getCachedStreamServers(params: {
  id: string;
  mediaType: MediaType;
  season?: number;
  episode?: number;
  lang?: StreamLanguage;
}): StreamResponse | null {
  const se = params.season ?? 1;
  const ep = params.episode ?? 1;
  const lang = params.lang ?? 'hi';
  const key = `${params.mediaType}:${params.id}:${se}:${ep}:${lang}`;
  const entry = streamValueCache.get(key);
  if (entry && Date.now() < entry.expiresAt) {
    return entry.value;
  }
  return null;
}

export function fetchHomeCatalog(signal?: AbortSignal): Promise<HomeCatalogResponse> {
  return apiGet<HomeCatalogResponse>('/api/netmirror/home', signal);
}

export function fetchTrendingNow(
  type: 'all' | 'movie' | 'tv' = 'all',
  signal?: AbortSignal
): Promise<CuratedCollection> {
  const qs = type !== 'all' ? `?type=${encodeURIComponent(type)}` : '';
  return apiGet<CuratedCollection>(`/api/netmirror/trending${qs}`, signal);
}

export function fetchGenres(signal?: AbortSignal): Promise<{ genres: GenreItem[] }> {
  return apiGet<{ genres: GenreItem[] }>('/api/netmirror/genres', signal);
}

export function fetchCollection(
  id: string,
  page = 0,
  signal?: AbortSignal
): Promise<BrowseResponse> {
  return apiGet<BrowseResponse>(
    `/api/netmirror/collection/${encodeURIComponent(id)}?page=${page}`,
    signal
  );
}

export function browseCatalog(
  filters: BrowseFilters,
  signal?: AbortSignal
): Promise<BrowseResponse> {
  const params = new URLSearchParams();
  params.set('page', String(filters.page ?? 0));
  if (filters.type && filters.type !== 'all') params.set('type', filters.type);
  if (filters.genreId) params.set('genreId', filters.genreId);
  if (filters.platform) params.set('platform', filters.platform);
  if (filters.dubbing) params.set('dubbing', filters.dubbing);
  if (filters.country) params.set('country', filters.country);
  if (filters.sortBy) params.set('sortBy', filters.sortBy);
  return apiGet<BrowseResponse>(`/api/netmirror/browse?${params.toString()}`, signal);
}

export function suggestTitles(
  query: string,
  signal?: AbortSignal
): Promise<{ results: MediaItem[] }> {
  return apiGet<{ results: MediaItem[] }>(
    `/api/netmirror/suggest?q=${encodeURIComponent(query)}`,
    signal
  );
}

export function searchTitles(
  query: string,
  page = 0,
  type: '' | '1' | '2' = '',
  signal?: AbortSignal
): Promise<BrowseResponse> {
  const params = new URLSearchParams({ q: query, page: String(page) });
  if (type) params.set('type', type);
  return apiGet<BrowseResponse>(`/api/netmirror/search?${params.toString()}`, signal);
}

export function fetchTitleDetail(
  mediaType: MediaType,
  id: string
): Promise<{ detail: MediaDetail; related: MediaItem[] }> {
  const key = `${mediaType}:${id}`;
  const cached = detailPromiseCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.promise;
  }
  const promise = apiGet<{ detail: MediaDetail; related: MediaItem[] }>(
    `/api/netmirror/detail/${mediaType}/${encodeURIComponent(id)}`
  )
    .then((value) => {
      setBounded(detailValueCache, key, { expiresAt: Date.now() + CLIENT_TTL_MS, value });
      return value;
    })
    .catch((err) => {
      detailPromiseCache.delete(key);
      detailValueCache.delete(key);
      throw err;
    });
  setBounded(detailPromiseCache, key, { expiresAt: Date.now() + CLIENT_TTL_MS, promise });
  return promise;
}

export function fetchStreamServers(params: {
  id: string;
  tmdbId?: string;
  subjectId?: string;
  title?: string;
  mediaType: MediaType;
  season?: number;
  episode?: number;
  lang?: StreamLanguage;
}): Promise<StreamResponse> {
  const se = params.season ?? 1;
  const ep = params.episode ?? 1;
  const lang = params.lang ?? 'hi';
  const key = `${params.mediaType}:${params.id}:${se}:${ep}:${lang}`;
  const cached = streamPromiseCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.promise;
  }

  const qs = new URLSearchParams({
    id: params.id,
    mediaType: params.mediaType,
    se: String(se),
    ep: String(ep),
    lang,
    v: '4',
  });
  if (params.tmdbId) qs.set('tmdbId', params.tmdbId);
  if (params.subjectId) qs.set('subjectId', params.subjectId);
  if (params.title) qs.set('title', params.title);

  const ttlMs = 15 * 60 * 1000;
  const promise = apiGet<StreamResponse>(`/api/netmirror/stream?${qs.toString()}`)
    .then((value) => {
      setBounded(streamValueCache, key, { expiresAt: Date.now() + ttlMs, value });
      return value;
    })
    .catch((err) => {
      streamPromiseCache.delete(key);
      streamValueCache.delete(key);
      throw err;
    });
  setBounded(streamPromiseCache, key, { expiresAt: Date.now() + ttlMs, promise });
  return promise;
}

function getPreferredLangSafe(): StreamLanguage {
  try {
    const saved = localStorage.getItem('boflix_preferred_lang_v1');
    if (
      saved &&
      ['hi', 'en', 'ja', 'orig', 'ta', 'te', 'ml', 'kn', 'ko', 'es', 'fr', 'de', 'zh', 'ar', 'pt', 'ru'].includes(saved)
    ) {
      return saved as StreamLanguage;
    }
  } catch {
    // Ignore storage errors
  }
  return 'hi';
}

function isSaveDataEnabled(): boolean {
  try {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    return Boolean(conn?.saveData);
  } catch {
    return false;
  }
}

export function prefetchTitle(item: Pick<MediaItem, 'id' | 'mediaType' | 'title'>): void {
  if (isSaveDataEnabled()) return;
  const lang = getPreferredLangSafe();
  fetchTitleDetail(item.mediaType, item.id).catch(() => {});
  fetchStreamServers({
    id: item.id,
    mediaType: item.mediaType,
    title: item.title,
    season: 1,
    episode: 1,
    lang,
  }).catch(() => {});
}

export function prefetchNextEpisode(params: {
  id: string;
  title?: string;
  tmdbId?: string;
  season: number;
  episode: number;
  lang?: StreamLanguage;
}): void {
  if (isSaveDataEnabled()) return;
  fetchStreamServers({
    id: params.id,
    title: params.title,
    tmdbId: params.tmdbId,
    mediaType: 'tv',
    season: params.season,
    episode: params.episode,
    lang: params.lang ?? getPreferredLangSafe(),
  }).catch(() => {});
}
