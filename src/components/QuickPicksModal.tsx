import {
  Bookmark,
  Check,
  Flame,
  LayoutGrid,
  Loader2,
  Play,
  RefreshCw,
  Shuffle,
  Star,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { browseCatalog, prefetchTitle } from '../lib/api';
import type { MediaItem } from '../types/media';
import { MediaImage } from './MediaImage';

interface QuickPicksModalProps {
  isOpen: boolean;
  seedItems?: MediaItem[];
  watchlistIds: Set<string>;
  onClose: () => void;
  onSelectItem: (item: MediaItem) => void;
  onToggleWatchlist: (item: MediaItem) => void;
}

type ModalView = 'shuffle' | 'grid';
type PicksTab = 'best' | 'new';
type PicksType = 'all' | '1' | '2';

function dedupeItems(items: MediaItem[]): MediaItem[] {
  const seen = new Set<string>();
  const out: MediaItem[] = [];
  for (const item of items) {
    if (!item?.id || !item?.title || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function QuickPicksModal({
  isOpen,
  seedItems = [],
  watchlistIds,
  onClose,
  onSelectItem,
  onToggleWatchlist,
}: QuickPicksModalProps) {
  const [view, setView] = useState<ModalView>('shuffle');
  const [typeFilter, setTypeFilter] = useState<PicksType>('all');
  const [activeTab, setActiveTab] = useState<PicksTab>('best');

  const [poolCache, setPoolCache] = useState<Record<string, MediaItem[]>>({});
  const [gridLoading, setGridLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrySeed, setRetrySeed] = useState(0);

  const [isShuffling, setIsShuffling] = useState(false);
  const [previewItem, setPreviewItem] = useState<MediaItem | null>(null);
  const [pickedItem, setPickedItem] = useState<MediaItem | null>(null);

  const shuffleTimerRef = useRef<number | null>(null);
  const lastPickedIdsRef = useRef<string[]>([]);

  const clearShuffleTimer = () => {
    if (shuffleTimerRef.current !== null) {
      window.clearTimeout(shuffleTimerRef.current);
      shuffleTimerRef.current = null;
    }
  };

  const baseSeedPool = useMemo(() => dedupeItems(seedItems), [seedItems]);

  const filterPool = useCallback(
    (items: MediaItem[], type: PicksType): MediaItem[] => {
      const clean = dedupeItems(items);
      if (type === '1') return clean.filter((i) => i.mediaType === 'movie');
      if (type === '2') return clean.filter((i) => i.mediaType === 'tv');
      return clean;
    },
    []
  );

  const gridCacheKey = `${activeTab}:${typeFilter}`;
  const gridItems = poolCache[gridCacheKey] || [];

  const runShuffle = useCallback(
    (sourcePool: MediaItem[]) => {
      clearShuffleTimer();
      const candidates = sourcePool.filter((item) => item.id && item.title);
      if (candidates.length === 0) {
        setIsShuffling(false);
        setPickedItem(null);
        setPreviewItem(null);
        return;
      }

      // Avoid repeating the last few picks when pool allows
      const recent = new Set(lastPickedIdsRef.current.slice(-6));
      const fresh = candidates.filter((item) => !recent.has(item.id));
      const pickPool = fresh.length > 0 ? fresh : candidates;
      const winner = pickPool[Math.floor(Math.random() * pickPool.length)];
      lastPickedIdsRef.current = [...lastPickedIdsRef.current.slice(-10), winner.id];

      setIsShuffling(true);
      setPickedItem(null);
      setError(null);

      // Smooth slot-style poster flash sequence (~1.1s total) before crisp reveal
      const totalSteps = 8;
      let step = 0;
      const tick = () => {
        if (step >= totalSteps) {
          setPreviewItem(winner);
          setPickedItem(winner);
          setIsShuffling(false);
          prefetchTitle(winner);
          return;
        }
        const flashItem = candidates[Math.floor(Math.random() * candidates.length)];
        setPreviewItem(flashItem);
        const delay = 85 + step * 22;
        step += 1;
        shuffleTimerRef.current = window.setTimeout(tick, delay);
      };
      tick();
    },
    []
  );

  const fetchAndShuffle = useCallback(
    async (type: PicksType) => {
      const localPool = filterPool(baseSeedPool, type);
      // Start animating immediately if we already have home catalog items
      if (localPool.length >= 6) {
        runShuffle(localPool);
      } else {
        setIsShuffling(true);
        setPickedItem(null);
        setPreviewItem(null);
        setError(null);
      }

      const randomPage = Math.floor(Math.random() * 4);
      const sortBy = Math.random() > 0.45 ? 'rating' : 'date';
      try {
        const res = await browseCatalog({
          page: randomPage,
          sortBy,
          type: type === 'all' ? undefined : type,
        });
        const fetched = filterPool(res.results || [], type);
        const combined = dedupeItems([...fetched, ...localPool]);
        if (combined.length > 0) {
          setPoolCache((prev) => ({
            ...prev,
            [`shuffle:${type}`]: combined,
          }));
          if (localPool.length < 6) {
            runShuffle(combined);
          }
        } else if (localPool.length === 0) {
          setIsShuffling(false);
          setError('No titles available right now. Please try again.');
        }
      } catch (err) {
        if (localPool.length === 0) {
          setIsShuffling(false);
          setError(err instanceof Error ? err.message : 'Could not load recommendations.');
        }
      }
    },
    [baseSeedPool, filterPool, runShuffle]
  );

  // Clean up timer on unmount / close
  useEffect(() => {
    if (!isOpen) {
      clearShuffleTimer();
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearShuffleTimer();
    };
  }, [isOpen, onClose]);

  // Trigger an instant shuffle pick when modal opens
  useEffect(() => {
    if (!isOpen || view !== 'shuffle') return;
    const cached = poolCache[`shuffle:${typeFilter}`];
    if (cached && cached.length >= 6 && retrySeed === 0) {
      runShuffle(cached);
      return;
    }
    void fetchAndShuffle(typeFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, view, typeFilter, retrySeed]);

  // Fetch curated Top & New grid only when the user switches to Grid view
  useEffect(() => {
    if (!isOpen || view !== 'grid') return;
    if (poolCache[gridCacheKey]?.length && retrySeed === 0) return;

    let cancelled = false;
    setGridLoading(true);
    setError(null);
    browseCatalog({
      page: 0,
      sortBy: activeTab === 'best' ? 'rating' : 'date',
      type: typeFilter === 'all' ? undefined : typeFilter,
    })
      .then((res) => {
        if (cancelled) return;
        const clean = dedupeItems(res.results || []);
        setPoolCache((prev) => ({ ...prev, [gridCacheKey]: clean }));
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load recommendations.');
        }
      })
      .finally(() => {
        if (!cancelled) setGridLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, view, activeTab, typeFilter, gridCacheKey, retrySeed, poolCache]);

  if (!isOpen) return null;

  const handleWatch = (item: MediaItem) => {
    prefetchTitle(item);
    onClose();
    onSelectItem(item);
  };

  const handleShuffleAgain = () => {
    const cached = poolCache[`shuffle:${typeFilter}`];
    const localPool = filterPool(baseSeedPool, typeFilter);
    const merged = dedupeItems([...(cached || []), ...localPool]);
    if (merged.length >= 6) {
      runShuffle(merged);
    } else {
      void fetchAndShuffle(typeFilter);
    }
  };

  const activeCard = pickedItem || previewItem;
  const isPickedSaved = pickedItem ? watchlistIds.has(pickedItem.id) : false;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Shuffle recommendation"
      className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#050b14] text-slate-100"
    >
      {/* Subtle atmospheric backdrop glow matching screenshot aesthetic */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        {pickedItem?.backdropPath && (
          <MediaImage
            src={pickedItem.backdropPath}
            alt=""
            mediaType={pickedItem.mediaType}
            variant="backdrop"
            className="h-full w-full scale-110 object-cover opacity-20 blur-3xl transition-opacity duration-500"
          />
        )}
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_20%,rgba(14,165,233,0.16),transparent_55%),linear-gradient(to_bottom,rgba(5,11,20,0.82),rgba(5,11,20,0.96))]" />
      </div>

      {/* Top Header */}
      <div className="relative z-10 mx-auto flex w-full max-w-[1060px] items-center justify-between gap-4 px-4 py-4 sm:px-8">
        <div className="inline-flex items-center gap-2 font-display text-lg sm:text-xl font-bold tracking-tight text-white">
          <span
            aria-hidden="true"
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[#0ea5e9]/45 bg-[#0ea5e9]/15 text-[#0ea5e9] text-sm font-bold"
          >
            B
          </span>
          <span>
            Bo<span className="text-[#0ea5e9]">flix</span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setView(view === 'shuffle' ? 'grid' : 'shuffle');
              setRetrySeed(0);
            }}
            className="inline-flex h-10 items-center gap-1.5 rounded-full border border-white/12 bg-[#0b1729]/85 px-3.5 text-xs font-semibold text-slate-200 backdrop-blur-md transition-colors hover:border-[#0ea5e9]/60 hover:text-white"
          >
            {view === 'shuffle' ? (
              <>
                <LayoutGrid className="h-3.5 w-3.5 text-[#0ea5e9]" />
                <span>Top &amp; New</span>
              </>
            ) : (
              <>
                <Shuffle className="h-3.5 w-3.5 text-[#0ea5e9]" />
                <span>Shuffle</span>
              </>
            )}
          </button>

          {view === 'shuffle' && (
            <button
              type="button"
              onClick={handleShuffleAgain}
              aria-label="Shuffle again"
              title="Shuffle again"
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#0ea5e9]/50 bg-[#0ea5e9]/15 text-[#38bdf8] backdrop-blur-md transition-transform hover:scale-105 hover:bg-[#0ea5e9]/25 hover:text-white active:scale-95"
            >
              <Shuffle className={`h-4 w-4 ${isShuffling ? 'animate-spin' : ''}`} />
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Shuffle"
            className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-[#0b1729]/85 text-slate-200 backdrop-blur-md transition-colors hover:border-[#0ea5e9] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main Content */}
      {view === 'shuffle' ? (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center overflow-y-auto px-5 pb-8 pt-2 text-center">
          <p className="text-[11px] sm:text-xs font-bold uppercase tracking-[0.22em] text-[#0ea5e9]">
            Shuffle
          </p>
          <h2 className="mt-2 max-w-md font-display text-2xl sm:text-4xl font-bold tracking-tight text-white">
            {isShuffling
              ? 'Picking something...'
              : pickedItem
                ? pickedItem.title
                : 'Find something to watch'}
          </h2>

          {/* Tall vertical poster card matching the attached Shuffle design */}
          <div className="mt-6 sm:mt-8 w-full max-w-[270px] sm:max-w-[295px]">
            <button
              type="button"
              disabled={!pickedItem || isShuffling}
              onClick={() => pickedItem && handleWatch(pickedItem)}
              aria-label={pickedItem ? `Watch ${pickedItem.title}` : 'Picking recommendation'}
              className={`group relative block aspect-[2/3] w-full overflow-hidden rounded-[26px] border transition-all duration-300 ${
                pickedItem && !isShuffling
                  ? 'border-[#0ea5e9]/45 bg-[#0b1729] shadow-[0_24px_70px_rgba(14,165,233,0.22)] hover:scale-[1.015] cursor-pointer'
                  : 'border-white/12 bg-[#14171c]/90 shadow-[0_18px_50px_rgba(0,0,0,0.65)] cursor-default'
              }`}
            >
              {activeCard ? (
                <>
                  <MediaImage
                    src={activeCard.backdropPath}
                    alt={activeCard.title}
                    mediaType={activeCard.mediaType}
                    className={`h-full w-full object-cover transition-all duration-200 ${
                      isShuffling ? 'opacity-25 blur-sm scale-105' : 'opacity-100 scale-100'
                    }`}
                  />
                  {pickedItem && !isShuffling && (
                    <>
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-[#050b14] via-[#050b14]/65 to-transparent"
                      />
                      <div className="absolute inset-x-4 bottom-4 flex items-center justify-between text-xs text-slate-200">
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#050b14]/80 px-2.5 py-1 font-mono font-semibold text-white backdrop-blur-sm">
                          <Star className="h-3 w-3 fill-[#f5c518] text-[#f5c518]" />
                          {pickedItem.voteAverage}
                        </span>
                        <span className="rounded-full bg-[#050b14]/80 px-2.5 py-1 font-medium text-sky-200 backdrop-blur-sm">
                          {pickedItem.releaseYear} ·{' '}
                          {pickedItem.mediaType === 'tv' ? 'Series' : 'Movie'}
                        </span>
                      </div>
                    </>
                  )}
                </>
              ) : (
                <div className="flex h-full w-full items-center justify-center">
                  <Loader2 className="h-7 w-7 animate-spin text-[#0ea5e9]/70" />
                </div>
              )}

              {isShuffling && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-[linear-gradient(120deg,transparent_25%,rgba(56,189,248,0.08)_50%,transparent_75%)] animate-pulse"
                />
              )}
            </button>
          </div>

          {/* Metadata & Error */}
          {error ? (
            <div className="mt-5 flex flex-col items-center gap-3">
              <p className="text-sm text-sky-300">{error}</p>
              <button
                type="button"
                onClick={() => setRetrySeed((n) => n + 1)}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-full bg-[#0ea5e9] px-5 text-xs font-semibold text-[#04101d] hover:bg-[#38bdf8]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Try Again</span>
              </button>
            </div>
          ) : (
            <div className="mt-5 flex flex-col items-center gap-4">
              {pickedItem && !isShuffling && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleWatch(pickedItem)}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[#0ea5e9] px-6 text-sm font-semibold text-[#04101d] shadow-lg transition-colors hover:bg-[#38bdf8]"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    <span>Watch Now</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleShuffleAgain}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-white/15 bg-[#0b1729] px-5 text-sm font-semibold text-white transition-colors hover:border-[#0ea5e9]"
                  >
                    <Shuffle className="h-4 w-4 text-[#0ea5e9]" />
                    <span>Shuffle Again</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleWatchlist(pickedItem)}
                    aria-label={isPickedSaved ? 'Remove from Watchlist' : 'Add to Watchlist'}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition-colors ${
                      isPickedSaved
                        ? 'border-[#0ea5e9] bg-[#0ea5e9]/20 text-sky-200'
                        : 'border-white/15 bg-[#0b1729] text-slate-200 hover:border-[#0ea5e9]/60'
                    }`}
                  >
                    {isPickedSaved ? (
                      <Check className="h-4 w-4 text-[#38bdf8]" />
                    ) : (
                      <Bookmark className="h-4 w-4" />
                    )}
                    <span>{isPickedSaved ? 'Saved' : 'Watchlist'}</span>
                  </button>
                </div>
              )}

              {/* Subtle Type Selector */}
              <div className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-[#0b1729]/85 p-1 backdrop-blur-md">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: '1', label: 'Movies' },
                    { id: '2', label: 'Series' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setTypeFilter(opt.id);
                      setRetrySeed(0);
                    }}
                    className={`min-h-[34px] rounded-full px-4 text-xs font-semibold transition-colors ${
                      typeFilter === opt.id
                        ? 'bg-[#0ea5e9] text-[#04101d]'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Optional Top & New Grid View */
        <div className="relative z-10 mx-auto flex w-full max-w-[1060px] flex-1 flex-col overflow-hidden px-4 pb-6 sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 pb-3">
            <div
              role="tablist"
              aria-label="Pick categories"
              className="inline-flex items-center rounded-xl border border-white/10 bg-[#0b1729] p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'best'}
                onClick={() => {
                  setActiveTab('best');
                  setRetrySeed(0);
                }}
                className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                  activeTab === 'best'
                    ? 'bg-[#0ea5e9] text-[#04101d]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Star className="h-3.5 w-3.5 fill-current" />
                <span>Best Rated</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'new'}
                onClick={() => {
                  setActiveTab('new');
                  setRetrySeed(0);
                }}
                className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                  activeTab === 'new'
                    ? 'bg-[#0ea5e9] text-[#04101d]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Flame className="h-3.5 w-3.5" />
                <span>Just Arrived</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: '1', label: 'Movies' },
                  { id: '2', label: 'Series' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setTypeFilter(opt.id);
                    setRetrySeed(0);
                  }}
                  className={`min-h-[34px] rounded-lg px-3 text-xs font-medium transition-colors ${
                    typeFilter === opt.id
                      ? 'border border-[#0ea5e9]/45 bg-[#0ea5e9]/18 text-sky-200'
                      : 'border border-white/8 bg-[#0d1829] text-slate-300 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto pt-4">
            {gridLoading ? (
              <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 text-slate-300">
                <Loader2 className="h-7 w-7 animate-spin text-[#0ea5e9]" />
                <p className="text-sm font-medium">
                  Finding {activeTab === 'best' ? 'top-rated picks' : 'newly released titles'}...
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {gridItems.slice(0, 12).map((item) => (
                  <button
                    key={`${gridCacheKey}-${item.id}`}
                    type="button"
                    onClick={() => handleWatch(item)}
                    className="group flex items-center gap-3.5 rounded-xl border border-white/8 bg-[#0b1729] p-2.5 text-left transition-all hover:border-[#0ea5e9]/60 hover:bg-[#0f2038]"
                  >
                    <div className="relative h-24 w-16 shrink-0 overflow-hidden rounded-lg bg-[#050b14]">
                      <MediaImage
                        src={item.backdropPath}
                        alt={item.title}
                        mediaType={item.mediaType}
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="line-clamp-2 text-sm font-semibold leading-snug text-white group-hover:text-sky-200">
                        {item.title}
                      </p>
                      <div className="flex items-center gap-1.5 text-xs text-slate-300 tabular-nums">
                        {item.voteAverage !== '—' && (
                          <>
                            <Star className="h-3 w-3 fill-[#f5c518] text-[#f5c518]" />
                            <span className="font-mono font-semibold text-white">
                              {item.voteAverage}
                            </span>
                            <span aria-hidden="true" className="text-slate-600">
                              ·
                            </span>
                          </>
                        )}
                        <span>{item.releaseYear}</span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <span>{item.mediaType === 'tv' ? 'Series' : 'Movie'}</span>
                      </div>
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#38bdf8]">
                        <Play className="h-3 w-3 fill-current" />
                        <span>Watch</span>
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
