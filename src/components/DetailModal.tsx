import {
  Bookmark,
  Check,
  ChevronRight,
  ExternalLink,
  Film,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Server,
  SkipForward,
  Star,
  Tv,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  fetchStreamServers,
  fetchTitleDetail,
  getCachedDetail,
  getCachedStreamServers,
  prefetchNextEpisode,
} from '../lib/api';
import { GENERATED_ASSETS } from '../lib/constants';
import {
  STREAM_LANGUAGE_OPTIONS,
  type DirectStreamOption,
  type MediaDetail,
  type MediaItem,
  type SeasonInfo,
  type StreamLanguage,
  type StreamServer,
  type SubtitleTrack,
} from '../types/media';
import { MediaCard } from './MediaCard';
import { MediaImage } from './MediaImage';
import { ProVideoPlayer } from './ProVideoPlayer';

interface DetailModalProps {
  item: MediaItem | null;
  watchlistIds: Set<string>;
  onClose: () => void;
  onSelectItem: (item: MediaItem) => void;
  onToggleWatchlist: (item: MediaItem) => void;
}

type TheaterMode = 'backdrop' | 'stream' | 'trailer';

function getEpisodesForSeason(seasonObj?: SeasonInfo): number[] {
  if (!seasonObj) return [1];
  if (seasonObj.allEp && seasonObj.allEp.trim()) {
    const parsed = seasonObj.allEp
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (parsed.length > 0) return parsed;
  }
  const count = Math.max(1, Math.min(seasonObj.ep || 1, 100));
  return Array.from({ length: count }, (_, idx) => idx + 1);
}

const LANGUAGE_STORAGE_KEY = 'boflix_preferred_lang_v1';
const SERVER_STORAGE_KEY = 'boflix_preferred_server_v4';

function getInitialLanguage(): StreamLanguage {
  try {
    const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (STREAM_LANGUAGE_OPTIONS.some((opt) => opt.code === saved)) {
      return saved as StreamLanguage;
    }
    return 'hi';
  } catch {
    return 'hi';
  }
}

function getInitialServerId(): string {
  try {
    const saved = localStorage.getItem(SERVER_STORAGE_KEY);
    if (saved === 'videasy' || saved === 'vidsrcwork' || saved === 'original') {
      return saved;
    }
    return 'vidsrcwork';
  } catch {
    return 'vidsrcwork';
  }
}

function getLanguageLabel(code: StreamLanguage): string {
  return STREAM_LANGUAGE_OPTIONS.find((opt) => opt.code === code)?.label || 'Original';
}

export function DetailModal({
  item,
  watchlistIds,
  onClose,
  onSelectItem,
  onToggleWatchlist,
}: DetailModalProps) {
  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [related, setRelated] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [theaterMode, setTheaterMode] = useState<TheaterMode>('stream');
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [selectedEpisode, setSelectedEpisode] = useState<number>(1);
  const [selectedLang, setSelectedLang] = useState<StreamLanguage>(getInitialLanguage);
  const [availableLangs, setAvailableLangs] = useState<StreamLanguage[]>(['hi', 'en', 'orig']);
  const [resolvedLang, setResolvedLang] = useState<StreamLanguage | null>(null);
  const [dubFound, setDubFound] = useState<boolean>(true);
  const [isJapaneseTitle, setIsJapaneseTitle] = useState<boolean>(false);

  const [directStreams, setDirectStreams] = useState<DirectStreamOption[]>([]);
  const [activeDirectIdx, setActiveDirectIdx] = useState<number>(0);
  const [subtitles, setSubtitles] = useState<SubtitleTrack[]>([]);
  const [servers, setServers] = useState<StreamServer[]>([]);
  const [activeServerId, setActiveServerId] = useState<string>(getInitialServerId);
  const [directError, setDirectError] = useState(false);
  const [directReloadKey, setDirectReloadKey] = useState(0);
  const [failedHlsIds, setFailedHlsIds] = useState<Set<string>>(() => new Set());
  const [failedEmbedIds, setFailedEmbedIds] = useState<Set<string>>(() => new Set());
  const [streamLoading, setStreamLoading] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [streamRetrySeed, setStreamRetrySeed] = useState(0);
  const [iframeReloadKey, setIframeReloadKey] = useState(0);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [iframeSlow, setIframeSlow] = useState(false);

  const theaterRef = useRef<HTMLDivElement>(null);
  const userPickedServerRef = useRef(false);
  const [isCssRotated, setIsCssRotated] = useState(false);
  const [isNativeLandscapeLocked, setIsNativeLandscapeLocked] = useState(false);
  const [isPortraitViewport, setIsPortraitViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false
  );

  const handleChangeLanguage = (lang: StreamLanguage) => {
    setSelectedLang(lang);
    setFailedEmbedIds(new Set());
    setDirectError(false);
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
    } catch {
      // Ignore storage errors
    }
  };

  const exitRotateMode = async () => {
    setIsCssRotated(false);
    setIsNativeLandscapeLocked(false);
    try {
      const orientationApi = screen.orientation as ScreenOrientation & {
        unlock?: () => void;
      };
      orientationApi?.unlock?.();
    } catch {
      // Ignore unsupported unlock errors
    }
    if (document.fullscreenElement && document.exitFullscreen) {
      await document.exitFullscreen().catch(() => {});
    }
  };

  const handleToggleRotate = async () => {
    if (isCssRotated || isNativeLandscapeLocked) {
      await exitRotateMode();
      return;
    }

    setTheaterMode('stream');
    let nativeLocked = false;

    try {
      const el = theaterRef.current;
      if (el && !document.fullscreenElement && el.requestFullscreen) {
        await el.requestFullscreen();
      }
      const orientationApi = screen.orientation as ScreenOrientation & {
        lock?: (orientation: 'landscape' | 'portrait' | 'any') => Promise<void>;
      };
      if (orientationApi && typeof orientationApi.lock === 'function') {
        await orientationApi.lock('landscape');
        nativeLocked = true;
        setIsNativeLandscapeLocked(true);
      }
    } catch {
      nativeLocked = false;
    }

    if (!nativeLocked) {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen().catch(() => {});
      }
      setIsCssRotated(true);
    }
  };

  useEffect(() => {
    const syncViewport = () => {
      setIsPortraitViewport(window.innerHeight > window.innerWidth);
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', syncViewport);
    };
  }, []);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) {
        setIsNativeLandscapeLocked(false);
        try {
          const orientationApi = screen.orientation as ScreenOrientation & {
            unlock?: () => void;
          };
          orientationApi?.unlock?.();
        } catch {
          // Ignore unlock errors
        }
      } else if (window.innerHeight > window.innerWidth) {
        try {
          const orientationApi = screen.orientation as ScreenOrientation & {
            lock?: (orientation: 'landscape' | 'portrait' | 'any') => Promise<void>;
          };
          orientationApi?.lock?.('landscape')?.catch?.(() => {});
        } catch {
          // Ignore orientation lock errors
        }
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isCssRotated) {
          void exitRotateMode();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, isCssRotated, onClose]);

  useEffect(() => {
    if (!item) {
      setDetail(null);
      setRelated([]);
      setDirectStreams([]);
      setSubtitles([]);
      setServers([]);
      setFailedHlsIds(new Set());
      setFailedEmbedIds(new Set());
      setIsCssRotated(false);
      setIsNativeLandscapeLocked(false);
      setDirectError(false);
      userPickedServerRef.current = false;
      return;
    }

    let cancelled = false;
    userPickedServerRef.current = false;
    setIsCssRotated(false);
    setIsNativeLandscapeLocked(false);
    setLoading(true);
    setError(null);
    setTheaterMode('stream');
    setSelectedSeason(1);
    setSelectedEpisode(1);
    setDirectStreams([]);
    setDirectError(false);
    setSubtitles([]);
    setServers([]);
    setActiveServerId(getInitialServerId());
    setFailedHlsIds(new Set());
    setFailedEmbedIds(new Set());
    setActiveDirectIdx(0);
    setStreamError(null);
    setAvailableLangs(['hi', 'en', 'orig']);
    setResolvedLang(null);
    setDubFound(true);
    setIsJapaneseTitle(false);

    const cachedDet = getCachedDetail(item.mediaType, item.id);
    if (cachedDet) {
      setDetail(cachedDet.detail);
      setRelated(cachedDet.related);
      setLoading(false);
      if (cachedDet.detail.seasons.length > 0) {
        const firstSeason = cachedDet.detail.seasons[0];
        const firstEps = getEpisodesForSeason(firstSeason);
        setSelectedSeason(firstSeason.se);
        setSelectedEpisode(firstEps[0] ?? 1);
      }
      return;
    }

    fetchTitleDetail(item.mediaType, item.id)
      .then((res) => {
        if (cancelled) return;
        setDetail(res.detail);
        setRelated(res.related);
        if (res.detail.seasons.length > 0) {
          const firstSeason = res.detail.seasons[0];
          const firstEps = getEpisodesForSeason(firstSeason);
          setSelectedSeason(firstSeason.se);
          setSelectedEpisode(firstEps[0] ?? 1);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load title details.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [item?.id, item?.mediaType]);

  // Resolve fast streaming servers immediately on open, episode switch, or language toggle
  useEffect(() => {
    if (!item) return;

    let cancelled = false;
    setStreamError(null);
    setActiveDirectIdx(0);
    setDirectError(false);
    setFailedHlsIds(new Set());
    setFailedEmbedIds(new Set());

    const applyStreamResponse = (res: Awaited<ReturnType<typeof fetchStreamServers>>) => {
      const nextServers = (res.servers || []).slice(0, 4);
      const nextDirect = res.directStreams || [];
      setDirectStreams(nextDirect);
      setSubtitles(res.subtitles || []);
      setServers(nextServers);
      if (Array.isArray(res.availableLanguages) && res.availableLanguages.length > 0) {
        setAvailableLangs(res.availableLanguages);
      }
      setResolvedLang(res.resolvedLanguage ?? res.language ?? selectedLang);
      setDubFound(res.dubFound !== false);
      setIsJapaneseTitle(Boolean(res.isJapanese));

      const visibleEmbeds = nextServers;
      const savedServer = getInitialServerId();
      const healthyRecommended = visibleEmbeds.find((s) => s.recommended)?.id;
      const preferredDefault =
        nextDirect.length > 0 && savedServer === 'original'
          ? 'original'
          : visibleEmbeds.some((s) => s.id === savedServer)
            ? savedServer
            : nextDirect.length > 0
              ? 'original'
              : healthyRecommended || visibleEmbeds[0]?.id || '';

      setActiveServerId((prev) => {
        if (userPickedServerRef.current) {
          if (prev === 'original' && nextDirect.length > 0) return prev;
          if (visibleEmbeds.some((s) => s.id === prev)) return prev;
        }
        return preferredDefault;
      });
    };

    const syncCached =
      streamRetrySeed === 0
        ? getCachedStreamServers({
            id: item.id,
            mediaType: item.mediaType,
            season: selectedSeason,
            episode: selectedEpisode,
            lang: selectedLang,
          })
        : null;

    if (syncCached) {
      applyStreamResponse(syncCached);
      setStreamLoading(false);
      return;
    }

    setStreamLoading(true);
    fetchStreamServers({
      id: item.id,
      title: item.title,
      mediaType: item.mediaType,
      season: selectedSeason,
      episode: selectedEpisode,
      lang: selectedLang,
    })
      .then((res) => {
        if (cancelled) return;
        applyStreamResponse(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setStreamError(err instanceof Error ? err.message : 'Streaming servers unavailable.');
        }
      })
      .finally(() => {
        if (!cancelled) setStreamLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    item?.id,
    item?.mediaType,
    item?.title,
    selectedSeason,
    selectedEpisode,
    selectedLang,
    streamRetrySeed,
  ]);

  // Smart preloading: prefetch the next TV episode's stream metadata while watching current episode
  useEffect(() => {
    if (!item || item.mediaType !== 'tv' || !detail) return;
    const seasonObj = detail.seasons.find((s) => s.se === selectedSeason) || detail.seasons[0];
    const eps = getEpisodesForSeason(seasonObj);
    const idx = eps.indexOf(selectedEpisode);
    const upcomingEp = idx >= 0 && idx + 1 < eps.length ? eps[idx + 1] : null;
    if (upcomingEp !== null) {
      prefetchNextEpisode({
        id: item.id,
        title: item.title,
        tmdbId: detail.tmdbId,
        season: selectedSeason,
        episode: upcomingEp,
        lang: selectedLang,
      });
    }
  }, [item?.id, item?.mediaType, item?.title, detail, selectedSeason, selectedEpisode, selectedLang]);

  // Reset backdrop loader & slow-load prompt whenever the active embed changes
  const activeEmbedUrlForTimer =
    theaterMode === 'stream' &&
    !(activeServerId === 'original' && directStreams.length > 0)
      ? (servers.find((s) => s.id === activeServerId) || servers[0])?.embedUrl || ''
      : '';

  useEffect(() => {
    if (!activeEmbedUrlForTimer) {
      setIframeLoaded(false);
      setIframeSlow(false);
      return;
    }
    setIframeLoaded(false);
    setIframeSlow(false);
    const timer = window.setTimeout(() => {
      setIframeSlow(true);
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [activeEmbedUrlForTimer, selectedSeason, selectedEpisode, selectedLang, iframeReloadKey]);

  if (!item) return null;

  const active = detail || item;
  const isSaved = watchlistIds.has(active.id);
  const activeSeasonObj =
    detail?.seasons.find((s) => s.se === selectedSeason) || detail?.seasons[0];
  const episodeNumbers = getEpisodesForSeason(activeSeasonObj);

  const hasOriginalDirect = directStreams.length > 0;
  const activeDirectStream = directStreams[activeDirectIdx] || directStreams[0] || null;
  // Show all 4 independent embed servers (plus Direct HD when available)
  const visibleEmbedServers = servers.slice(0, 4);
  const isUsingOriginal = activeServerId === 'original' && hasOriginalDirect;
  const activeEmbedServer =
    visibleEmbedServers.find((s) => s.id === activeServerId) || visibleEmbedServers[0] || null;

  const serverChoices: Array<{
    key: string;
    label: string;
    shortName: string;
    isDirect: boolean;
  }> = [
    ...(hasOriginalDirect
      ? [
          {
            key: 'original',
            label: 'Direct HD',
            shortName: 'Direct HD',
            isDirect: true,
          },
        ]
      : []),
    ...visibleEmbedServers.map((srv, idx) => {
      const compactName = srv.shortName.replace(/\s+HD$/i, '');
      return {
        key: srv.id,
        label: `S${idx + 1} · ${compactName}`,
        shortName: srv.shortName,
        isDirect: false,
      };
    }),
  ];

  const activeChoiceKey = isUsingOriginal ? 'original' : activeEmbedServer?.id || '';
  const alternateServer =
    serverChoices.find(
      (choice) => choice.key !== activeChoiceKey && !failedEmbedIds.has(choice.key)
    ) ||
    serverChoices.find((choice) => choice.key !== activeChoiceKey) ||
    null;

  const selectServerChoice = (key: string) => {
    userPickedServerRef.current = true;
    setActiveServerId(key);
    setDirectError(false);
    setFailedEmbedIds((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    setTheaterMode('stream');
    try {
      localStorage.setItem(SERVER_STORAGE_KEY, key);
    } catch {
      // Ignore storage errors
    }
  };

  const currentEpisodeIndex = episodeNumbers.indexOf(selectedEpisode);
  const nextEpisode =
    currentEpisodeIndex >= 0 && currentEpisodeIndex + 1 < episodeNumbers.length
      ? episodeNumbers[currentEpisodeIndex + 1]
      : null;

  const metadataParts = [
    active.mediaType === 'tv' ? 'Web Series' : 'Movie',
    active.releaseYear,
    active.country,
    detail?.durationMinutes ? `${detail.durationMinutes} min` : null,
  ].filter(Boolean);

  const startStreaming = () => {
    setTheaterMode('stream');
    theaterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={active.title}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#02060d]/88 sm:p-4 lg:p-6 backdrop-blur-md"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative flex max-h-[96vh] sm:max-h-[92vh] w-full max-w-[1060px] flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-white/10 bg-[#081221] shadow-[0_24px_80px_rgba(0,0,0,0.75)]"
      >
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close detail view"
          className="absolute right-3 top-3 sm:right-4 sm:top-4 z-30 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-[#050b14]/80 text-slate-200 backdrop-blur-md transition-colors hover:bg-[#0ea5e9] hover:border-[#0ea5e9] hover:text-[#04101d] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9]"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="overflow-y-auto no-scrollbar sm:scrollbar-auto">
          {/* Media Theater Stage */}
          <div
            ref={theaterRef}
            className={
              isCssRotated
                ? 'fixed inset-0 z-[90] bg-black overflow-hidden'
                : 'relative aspect-video w-full bg-black overflow-hidden'
            }
          >
            <div
              className={
                isCssRotated && isPortraitViewport
                  ? 'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rotate-90 w-[100dvh] h-[100dvw] bg-black overflow-hidden'
                  : 'relative h-full w-full bg-black overflow-hidden'
              }
            >
              {isCssRotated && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void exitRotateMode();
                  }}
                  aria-label="Exit landscape rotation"
                  className="absolute right-3 top-3 z-30 inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-white/20 bg-black/75 px-3.5 text-xs font-medium text-white backdrop-blur-sm transition-colors hover:bg-[#0ea5e9] hover:text-[#04101d]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Exit</span>
                </button>
              )}

              {theaterMode === 'stream' ? (
                streamLoading && !activeEmbedServer && !activeDirectStream ? (
                  <div className="relative h-full w-full bg-[#050b14] overflow-hidden" aria-label="Player stage">
                    <MediaImage
                      src={active.backdropPath || GENERATED_ASSETS.heroBackdrop}
                      alt={active.title}
                      mediaType={active.mediaType}
                      variant="backdrop"
                      priority
                      className="h-full w-full object-cover opacity-45 blur-[2px]"
                    />
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-black/35">
                      <Loader2 className="h-9 w-9 animate-spin text-[#0ea5e9]" />
                      <span className="text-xs font-medium text-slate-200">Loading player...</span>
                    </div>
                  </div>
                ) : isUsingOriginal && activeDirectStream ? (
                  directError ? (
                    <div className="relative flex h-full w-full flex-col items-center justify-center gap-3 bg-[#050b14] p-6 text-center overflow-hidden">
                      <MediaImage
                        src={active.backdropPath || GENERATED_ASSETS.heroBackdrop}
                        alt={active.title}
                        mediaType={active.mediaType}
                        variant="backdrop"
                        className="absolute inset-0 h-full w-full scale-110 object-cover opacity-25 blur-xl"
                      />
                      <div className="relative z-10 flex flex-col items-center gap-3">
                        <p className="text-sm font-semibold text-white">
                          Direct HD stream couldn&apos;t load right now
                        </p>
                        <p className="max-w-xs text-xs text-slate-300">
                          You stayed on Direct HD. Tap Retry or choose{' '}
                          {alternateServer?.shortName || 'Server 2'}.
                        </p>
                        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setDirectError(false);
                              setActiveDirectIdx(0);
                              setDirectReloadKey((n) => n + 1);
                            }}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#0ea5e9] px-4 text-xs font-semibold text-[#04101d] hover:bg-[#38bdf8]"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            <span>Retry Direct HD</span>
                          </button>
                          {alternateServer && (
                            <button
                              type="button"
                              onClick={() => selectServerChoice(alternateServer.key)}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#0b1729] px-4 text-xs font-semibold text-white hover:border-[#0ea5e9]/60"
                            >
                              <SkipForward className="h-3.5 w-3.5" />
                              <span>Use {alternateServer.shortName}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <ProVideoPlayer
                      key={`orig-${active.id}-${selectedSeason}-${selectedEpisode}-${resolvedLang || selectedLang}-${directReloadKey}`}
                      storageKey={`${active.mediaType}:${active.id}:${selectedSeason}:${selectedEpisode}`}
                      title={active.title}
                      poster={active.backdropPath || GENERATED_ASSETS.heroBackdrop}
                      directStreams={directStreams}
                      subtitles={subtitles}
                      preferredLang={resolvedLang || selectedLang}
                      autoPlay
                      alternateServerLabel={alternateServer?.shortName}
                      onSwitchAlternateServer={
                        alternateServer ? () => selectServerChoice(alternateServer.key) : undefined
                      }
                    />
                  )
                ) : activeEmbedServer ? (
                  activeEmbedServer.hlsUrl && !failedHlsIds.has(activeEmbedServer.id) ? (
                    <ProVideoPlayer
                      key={`hls-${activeEmbedServer.id}-${active.id}-${selectedSeason}-${selectedEpisode}`}
                      storageKey={`${active.mediaType}:${active.id}:${selectedSeason}:${selectedEpisode}`}
                      title={active.title}
                      poster={active.backdropPath || GENERATED_ASSETS.heroBackdrop}
                      hlsSrc={activeEmbedServer.hlsUrl}
                      hlsProxySrc={activeEmbedServer.hlsProxyUrl}
                      subtitles={subtitles}
                      preferredLang={selectedLang}
                      autoPlay
                      alternateServerLabel={alternateServer?.shortName}
                      onSwitchAlternateServer={
                        alternateServer ? () => selectServerChoice(alternateServer.key) : undefined
                      }
                      onFatalHlsError={() => {
                        const failedId = activeEmbedServer.id;
                        setFailedHlsIds((prev) => {
                          const next = new Set(prev);
                          next.add(failedId);
                          return next;
                        });
                      }}
                    />
                  ) : failedEmbedIds.has(activeEmbedServer.id) ? (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-6 text-center">
                      <p className="text-sm font-semibold text-white">
                        {activeEmbedServer.shortName} could not load right now
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setFailedEmbedIds(new Set());
                            setIframeReloadKey((n) => n + 1);
                          }}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#0ea5e9] px-4 text-xs font-semibold text-[#04101d] hover:bg-[#38bdf8]"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>Retry {activeEmbedServer.shortName}</span>
                        </button>
                        {alternateServer && (
                          <button
                            type="button"
                            onClick={() => selectServerChoice(alternateServer.key)}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#0b1729] px-4 text-xs font-semibold text-white hover:border-[#0ea5e9]/60"
                          >
                            <SkipForward className="h-3.5 w-3.5" />
                            <span>Use {alternateServer.shortName}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    /* Sandbox disabled for full unrestricted server compatibility. Backdrop loader prevents black screen while iframe initializes. */
                    <div className="relative h-full w-full bg-[#050b14]">
                      <iframe
                        key={`${activeEmbedServer.id}-${active.id}-${selectedSeason}-${selectedEpisode}-${selectedLang}-${iframeReloadKey}`}
                        src={activeEmbedServer.embedUrl}
                        title={`${active.title} — ${activeEmbedServer.name}`}
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen; screen-wake-lock"
                        allowFullScreen
                        loading="eager"
                        referrerPolicy="strict-origin-when-cross-origin"
                        onLoad={() => {
                          setIframeLoaded(true);
                          setIframeSlow(false);
                        }}
                        onError={() => {
                          const failedId = activeEmbedServer.id;
                          const nextFailed = new Set(failedEmbedIds);
                          nextFailed.add(failedId);
                          setFailedEmbedIds(nextFailed);
                          const nextCandidate = serverChoices.find(
                            (choice) => choice.key !== failedId && !nextFailed.has(choice.key)
                          );
                          if (nextCandidate) {
                            setActiveServerId(nextCandidate.key);
                          }
                        }}
                        className="h-full w-full border-0 bg-black"
                      />

                      {!iframeLoaded && !iframeSlow && (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-[#050b14]/90 transition-opacity duration-300"
                        >
                          <MediaImage
                            src={active.backdropPath || GENERATED_ASSETS.heroBackdrop}
                            alt=""
                            mediaType={active.mediaType}
                            variant="backdrop"
                            className="absolute inset-0 h-full w-full object-cover opacity-35 blur-sm"
                          />
                          <div className="relative z-10 flex flex-col items-center gap-2.5">
                            <Loader2 className="h-9 w-9 animate-spin text-[#0ea5e9]" />
                            <span className="text-xs font-medium text-slate-100 drop-shadow">
                              Connecting to {activeEmbedServer.shortName}...
                            </span>
                          </div>
                        </div>
                      )}

                      {!iframeLoaded && iframeSlow && (
                        <div className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#050b14]/92 px-3 py-2 text-xs text-slate-200 shadow-lg backdrop-blur-md">
                          <span className="whitespace-nowrap text-slate-300">
                            Slow to load?
                          </span>
                          {alternateServer && (
                            <button
                              type="button"
                              onClick={() => selectServerChoice(alternateServer.key)}
                              className="inline-flex min-h-[28px] items-center gap-1 rounded-lg bg-[#0ea5e9] px-2.5 font-semibold text-[#04101d] hover:bg-[#38bdf8] whitespace-nowrap"
                            >
                              <SkipForward className="h-3 w-3" />
                              <span>Try {alternateServer.shortName}</span>
                            </button>
                          )}
                          <a
                            href={activeEmbedServer.embedUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-[28px] items-center gap-1 rounded-lg border border-white/15 bg-[#0b1729] px-2.5 font-medium text-white hover:border-[#0ea5e9]/60 whitespace-nowrap"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>Open</span>
                          </a>
                        </div>
                      )}
                    </div>
                  )
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#050b14] p-6 text-center">
                    <p className="text-sm font-medium text-sky-300">
                      {streamError || 'No streaming server could be loaded for this title.'}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setStreamRetrySeed((n) => n + 1)}
                        className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#0ea5e9] px-4 text-xs font-semibold text-[#04101d] hover:bg-[#38bdf8]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Retry Servers</span>
                      </button>
                      {detail?.trailerUrl && (
                        <button
                          type="button"
                          onClick={() => setTheaterMode('trailer')}
                          className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-4 text-xs font-semibold text-white hover:bg-white/10"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          <span>Play Trailer</span>
                        </button>
                      )}
                    </div>
                  </div>
                )
              ) : theaterMode === 'trailer' && detail?.trailerUrl ? (
                <ProVideoPlayer
                  storageKey={`trailer:${active.id}`}
                  title={`${active.title} Trailer`}
                  poster={detail.backdropPath || GENERATED_ASSETS.heroBackdrop}
                  singleSrc={detail.trailerUrl}
                  autoPlay
                />
              ) : (
                <>
                  <MediaImage
                    src={active.backdropPath}
                    alt={active.title}
                    mediaType={active.mediaType}
                    variant="backdrop"
                    className="h-full w-full object-cover"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#081221] via-[#081221]/30 to-transparent"
                  />
                  <button
                    type="button"
                    onClick={startStreaming}
                    aria-label={`Play ${active.title}`}
                    className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 inline-flex h-16 w-16 items-center justify-center rounded-full bg-[#0ea5e9] text-[#04101d] shadow-xl transition-transform duration-150 hover:scale-105 hover:bg-[#38bdf8] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#0ea5e9]/40"
                  >
                    <Play className="h-7 w-7 fill-current ml-0.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Clean Player Controls: 4 Fast Servers with Built-in Language Selector INSIDE each server */}
          <div className="border-b border-white/8 bg-[#0b1729] px-4 py-3.5 sm:px-6 space-y-3">
            {/* Compact Header + Quick Action Tools */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300">
                <Server className="h-3.5 w-3.5 text-[#0ea5e9]" aria-hidden="true" />
                <span>
                  {active.mediaType === 'tv'
                    ? `Servers · S${String(selectedSeason).padStart(2, '0')} E${String(
                        selectedEpisode
                      ).padStart(2, '0')}`
                    : 'Servers'}
                </span>
              </span>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setTheaterMode('stream');
                    if (isUsingOriginal) {
                      setDirectError(false);
                      setDirectReloadKey((n) => n + 1);
                    } else {
                      setFailedEmbedIds(new Set());
                      setIframeReloadKey((n) => n + 1);
                    }
                  }}
                  title="Reload current server"
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#050b14] px-2.5 text-xs font-medium text-slate-200 whitespace-nowrap transition-colors hover:border-[#0ea5e9]/60 hover:text-white"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Reload</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    void handleToggleRotate();
                  }}
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    isCssRotated || isNativeLandscapeLocked
                      ? 'bg-[#0ea5e9] text-[#04101d]'
                      : 'border border-white/10 bg-[#050b14] text-slate-200 hover:border-[#0ea5e9]/60 hover:text-white'
                  }`}
                >
                  {isCssRotated || isNativeLandscapeLocked ? (
                    <RotateCcw className="h-3.5 w-3.5" />
                  ) : (
                    <RotateCw className="h-3.5 w-3.5" />
                  )}
                  <span>{isCssRotated || isNativeLandscapeLocked ? 'Portrait' : 'Rotate'}</span>
                </button>

                {activeEmbedServer?.embedUrl && !isUsingOriginal && (
                  <a
                    href={activeEmbedServer.embedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open player directly outside preview sandbox"
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#050b14] px-2.5 text-xs font-medium text-slate-200 whitespace-nowrap transition-colors hover:border-[#0ea5e9]/60 hover:text-white"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Open</span>
                  </a>
                )}

                {active.mediaType === 'tv' && nextEpisode !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedEpisode(nextEpisode);
                      setTheaterMode('stream');
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#0ea5e9]/18 border border-[#0ea5e9]/45 px-2.5 text-xs font-semibold text-sky-200 hover:bg-[#0ea5e9]/30 whitespace-nowrap"
                  >
                    <span>Ep {nextEpisode}</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Fast Ad-Free Server Cards — Full readable names + Multi-Language selector INSIDE each server */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {serverChoices.map((choice, idx) => {
                const isActive = theaterMode === 'stream' && activeChoiceKey === choice.key;
                const spanLastOdd =
                  serverChoices.length === 3 && idx === 2 ? 'col-span-2 sm:col-span-1' : '';
                return (
                  <div
                    key={choice.key}
                    className={`flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between rounded-xl border p-2 transition-all ${spanLastOdd} ${
                      isActive
                        ? 'border-[#0ea5e9] bg-[#0ea5e9] text-[#04101d] shadow-md'
                        : 'border-white/10 bg-[#050b14] text-slate-200 hover:border-[#0ea5e9]/60'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectServerChoice(choice.key)}
                      className="min-w-0 flex-1 px-1 py-0.5 text-left text-xs font-semibold whitespace-nowrap truncate"
                    >
                      {choice.label}
                    </button>

                    <select
                      aria-label={`Select language for ${choice.label}`}
                      value={selectedLang}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const nextLang = e.target.value as StreamLanguage;
                        handleChangeLanguage(nextLang);
                        if (!isActive) {
                          selectServerChoice(choice.key);
                        }
                      }}
                      className={`h-8 sm:h-7 w-full sm:w-auto shrink-0 cursor-pointer rounded-lg border px-2 text-[11px] font-semibold outline-none ${
                        isActive
                          ? 'border-[#04101d]/20 bg-[#04101d]/12 text-[#04101d]'
                          : 'border-white/15 bg-[#0d1829] text-slate-100'
                      }`}
                    >
                      {STREAM_LANGUAGE_OPTIONS.map((opt) => (
                        <option
                          key={opt.code}
                          value={opt.code}
                          className="bg-[#081221] text-slate-100"
                        >
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>

            {!streamLoading && !dubFound && resolvedLang && (
              <p className="text-[11px] text-sky-200/90">
                No {getLanguageLabel(selectedLang)} dub available — playing{' '}
                {getLanguageLabel(resolvedLang)} (original language).
              </p>
            )}

            {isUsingOriginal && directStreams.length > 1 && (
              <div className="flex items-center gap-1.5 pt-0.5">
                <span className="text-[11px] text-slate-400 mr-1">Quality:</span>
                {directStreams.map((ds, idx) => (
                  <button
                    key={`${ds.resolution}-${idx}`}
                    type="button"
                    onClick={() => {
                      setDirectError(false);
                      setActiveDirectIdx(idx);
                    }}
                    className={`min-h-[28px] rounded-md px-2.5 font-mono text-xs transition-colors ${
                      activeDirectIdx === idx
                        ? 'bg-[#0ea5e9]/25 text-sky-200 font-semibold'
                        : 'bg-[#050b14] text-slate-400 hover:text-white'
                    }`}
                  >
                    {ds.resolution}p
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Body Content */}
          <div className="px-4 py-6 sm:px-6 sm:py-7 space-y-7">
            {/* Title, Metadata & Clean Action Row */}
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
                  {active.title}
                </h2>
                <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-slate-300">
                  {active.voteAverage !== '—' && (
                    <span className="inline-flex items-center gap-1 font-mono font-semibold text-white tabular-nums">
                      <Star className="h-3.5 w-3.5 fill-[#f5c518] text-[#f5c518]" />
                      {active.voteAverage}
                    </span>
                  )}
                  {metadataParts.map((part, idx) => (
                    <span key={`${part}-${idx}`} className="inline-flex items-center gap-2.5">
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span>{part}</span>
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={startStreaming}
                  className="inline-flex min-h-[44px] flex-1 sm:flex-none items-center justify-center gap-2 rounded-xl bg-[#0ea5e9] px-5 text-sm font-semibold text-[#04101d] transition-colors hover:bg-[#38bdf8] whitespace-nowrap"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>
                    {active.mediaType === 'tv'
                      ? `Watch S${selectedSeason} E${selectedEpisode}`
                      : 'Play Now'}
                  </span>
                </button>

                {detail?.trailerUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      setTheaterMode((prev) => (prev === 'trailer' ? 'backdrop' : 'trailer'))
                    }
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#0f1f36] px-4 text-sm font-medium text-slate-100 transition-colors hover:bg-[#172e4e] whitespace-nowrap"
                  >
                    <Film className="h-4 w-4" />
                    <span>{theaterMode === 'trailer' ? 'Close Trailer' : 'Trailer'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onToggleWatchlist(active)}
                  className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-4 text-sm font-medium transition-colors whitespace-nowrap ${
                    isSaved
                      ? 'border-[#0ea5e9]/60 bg-[#0ea5e9]/15 text-sky-200'
                      : 'border-white/15 bg-[#0f1f36] text-slate-100 hover:bg-[#172e4e]'
                  }`}
                >
                  {isSaved ? (
                    <Check className="h-4 w-4 text-[#0ea5e9]" />
                  ) : (
                    <Bookmark className="h-4 w-4" />
                  )}
                  <span>{isSaved ? 'Saved' : 'Watchlist'}</span>
                </button>
              </div>
            </div>

            {loading ? (
              <div className="space-y-3">
                <div className="h-4 w-3/4 animate-pulse rounded bg-slate-800" />
                <div className="h-4 w-2/3 animate-pulse rounded bg-slate-800" />
                <div className="h-20 w-full animate-pulse rounded-xl bg-slate-900" />
              </div>
            ) : error ? (
              <p className="text-sm text-sky-300">{error}</p>
            ) : (
              <>
                {/* Synopsis & Genres */}
                <div className="space-y-2.5 border-t border-white/8 pt-5">
                  {detail?.genres && detail.genres.length > 0 && (
                    <p className="text-xs font-medium text-slate-400">
                      Genres: <span className="text-slate-200">{detail.genres.join(' · ')}</span>
                    </p>
                  )}
                  <p className="max-w-3xl text-sm sm:text-[15px] leading-relaxed text-slate-300">
                    {detail?.description}
                  </p>
                </div>

                {/* Seasons & Episodes Navigator */}
                {detail?.mediaType === 'tv' && detail.seasons.length > 0 && (
                  <div className="border-t border-white/8 pt-6">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-center gap-2">
                        <Tv className="h-4 w-4 text-[#0ea5e9]" aria-hidden="true" />
                        <h3 className="font-display text-lg font-semibold text-white">
                          Seasons &amp; Episodes
                        </h3>
                      </div>

                      <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                        {detail.seasons.map((season, idx) => (
                          <button
                            key={`season-${season.se}-${idx}`}
                            type="button"
                            onClick={() => {
                              const eps = getEpisodesForSeason(season);
                              setSelectedSeason(season.se);
                              setSelectedEpisode(eps[0] ?? 1);
                            }}
                            className={`min-h-[36px] shrink-0 rounded-lg px-3 text-xs font-mono font-medium whitespace-nowrap transition-colors ${
                              selectedSeason === season.se
                                ? 'bg-[#0ea5e9] text-[#04101d] font-semibold'
                                : 'border border-white/10 bg-[#0d1829] text-slate-300 hover:bg-[#162742]'
                            }`}
                          >
                            S{season.se} ({getEpisodesForSeason(season).length})
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4 md:grid-cols-5">
                      {episodeNumbers.map((epNum, idx) => {
                        const isSelected = selectedEpisode === epNum;
                        return (
                          <button
                            key={`ep-${selectedSeason}-${epNum}-${idx}`}
                            type="button"
                            onClick={() => {
                              setSelectedEpisode(epNum);
                              startStreaming();
                            }}
                            className={`flex min-h-[46px] items-center justify-between rounded-xl border px-3.5 py-2 text-left transition-colors ${
                              isSelected
                                ? 'border-[#0ea5e9] bg-[#0ea5e9]/18 text-white'
                                : 'border-white/8 bg-[#0d1829] text-slate-300 hover:border-white/20 hover:text-white'
                            }`}
                          >
                            <span className="font-mono text-xs font-medium tabular-nums">
                              S{String(selectedSeason).padStart(2, '0')} · E
                              {String(epNum).padStart(2, '0')}
                            </span>
                            <Play className="h-3.5 w-3.5 shrink-0 opacity-80" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Cast & Crew */}
                {detail?.cast && detail.cast.length > 0 && (
                  <div className="border-t border-white/8 pt-6">
                    <h3 className="font-display text-lg font-semibold text-white mb-4">
                      Cast &amp; Credits
                    </h3>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
                      {detail.cast.slice(0, 8).map((person, idx) => (
                        <div
                          key={`${person.staffId}-${idx}`}
                          className="flex items-center gap-3 rounded-xl border border-white/8 bg-[#0d1829] p-2.5"
                        >
                          <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-slate-900">
                            {person.avatarUrl ? (
                              <MediaImage
                                src={person.avatarUrl}
                                alt={person.name}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center font-display text-sm font-semibold text-slate-400">
                                {person.name.charAt(0)}
                              </div>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-100 truncate">
                              {person.name}
                            </p>
                            {person.character && (
                              <p className="text-xs text-slate-400 truncate">{person.character}</p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Related Titles */}
                {related.length > 0 && (
                  <div className="border-t border-white/8 pt-6">
                    <h3 className="font-display text-lg font-semibold text-white mb-4">
                      Similar Titles
                    </h3>
                    <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4">
                      {related.slice(0, 4).map((rel, idx) => (
                        <MediaCard
                          key={`related-${rel.id}-${idx}`}
                          item={rel}
                          isSaved={watchlistIds.has(rel.id)}
                          onSelect={onSelectItem}
                          onToggleWatchlist={onToggleWatchlist}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
