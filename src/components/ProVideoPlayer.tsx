import {
  Captions,
  Check,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Settings,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DirectStreamOption, StreamLanguage, SubtitleTrack } from '../types/media';

const PLAYBACK_PROGRESS_KEY = 'boflix_playback_progress_v1';
const PLAYER_PREFS_KEY = 'boflix_player_prefs_v1';
const PLAYBACK_SPEEDS = [0.5, 1, 1.25, 1.5, 2] as const;

interface PlayerPrefs {
  volume: number;
  muted: boolean;
  rate: number;
}

function loadPlayerPrefs(): PlayerPrefs {
  try {
    const raw = localStorage.getItem(PLAYER_PREFS_KEY);
    if (!raw) return { volume: 1, muted: false, rate: 1 };
    const parsed = JSON.parse(raw) as Partial<PlayerPrefs>;
    const volume =
      typeof parsed.volume === 'number' && parsed.volume >= 0 && parsed.volume <= 1
        ? parsed.volume
        : 1;
    const rate = PLAYBACK_SPEEDS.includes(parsed.rate as (typeof PLAYBACK_SPEEDS)[number])
      ? (parsed.rate as number)
      : 1;
    return { volume, muted: Boolean(parsed.muted), rate };
  } catch {
    return { volume: 1, muted: false, rate: 1 };
  }
}

function savePlayerPrefs(prefs: PlayerPrefs): void {
  try {
    localStorage.setItem(PLAYER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors
  }
}

interface ProgressRecord {
  time: number;
  duration: number;
  updatedAt: number;
}

type ProgressStore = Record<string, ProgressRecord>;

function loadProgress(key: string): number {
  if (!key) return 0;
  try {
    const raw = localStorage.getItem(PLAYBACK_PROGRESS_KEY);
    if (!raw) return 0;
    const store = JSON.parse(raw) as ProgressStore;
    const rec = store[key];
    if (!rec || !Number.isFinite(rec.time) || !Number.isFinite(rec.duration)) return 0;
    if (rec.duration <= 30) return 0;
    // Ignore positions near the very beginning (< 5s) or finished (>= 95%)
    if (rec.time < 5 || rec.time / rec.duration >= 0.95) return 0;
    return rec.time;
  } catch {
    return 0;
  }
}

function saveProgress(key: string, time: number, duration: number): void {
  if (!key || !Number.isFinite(time) || !Number.isFinite(duration) || duration <= 30) return;
  try {
    const raw = localStorage.getItem(PLAYBACK_PROGRESS_KEY);
    const store: ProgressStore = raw ? (JSON.parse(raw) as ProgressStore) : {};
    if (time / duration >= 0.95) {
      delete store[key];
    } else if (time >= 5) {
      store[key] = { time, duration, updatedAt: Date.now() };
      // Keep storage bounded to the 60 most recent titles
      const entries = Object.entries(store);
      if (entries.length > 60) {
        entries
          .sort((a, b) => a[1].updatedAt - b[1].updatedAt)
          .slice(0, entries.length - 60)
          .forEach(([oldKey]) => delete store[oldKey]);
      }
    }
    localStorage.setItem(PLAYBACK_PROGRESS_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota errors
  }
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatQualityLabel(height: number): string {
  if (height >= 2000) return '2160p 4K';
  if (height >= 1400) return '1440p 2K';
  if (height >= 1000) return '1080p Full HD';
  if (height >= 680) return '720p HD';
  if (height >= 450) return '480p';
  return `${height}p`;
}

function pickBestAutoDirectIndex(streams: DirectStreamOption[]): number {
  if (streams.length <= 1) return 0;
  const conn = (
    navigator as Navigator & { connection?: { effectiveType?: string; saveData?: boolean } }
  ).connection;
  const saveData = Boolean(conn?.saveData);
  const eff = conn?.effectiveType || '4g';
  const maxWidth =
    typeof window !== 'undefined'
      ? Math.round(window.innerWidth * Math.min(window.devicePixelRatio || 1, 2))
      : 1280;

  let targetMax = 2160;
  if (saveData || eff === 'slow-2g' || eff === '2g') {
    targetMax = 360;
  } else if (eff === '3g') {
    targetMax = 480;
  } else if (maxWidth <= 900) {
    targetMax = 720;
  } else if (maxWidth <= 1440) {
    targetMax = 1080;
  }

  const parsed = streams.map((s, idx) => ({
    idx,
    res: Number.parseInt(s.resolution, 10) || 0,
  }));
  const within = parsed.filter((p) => p.res > 0 && p.res <= targetMax).sort((a, b) => b.res - a.res);
  if (within.length > 0) return within[0].idx;
  const ascending = parsed.filter((p) => p.res > 0).sort((a, b) => a.res - b.res);
  return ascending[0]?.idx ?? 0;
}

interface QualityOption {
  id: string; // 'auto' | level index | direct stream index
  label: string;
  height: number;
}

interface ProVideoPlayerProps {
  /** Unique key for remembering playback position (e.g. "movie:123" or "tv:123:1:1") */
  storageKey: string;
  title: string;
  poster?: string;
  /** Optional adaptive HLS playlist URL */
  hlsSrc?: string;
  /** Optional proxy fallback URL when direct HLS fails CORS */
  hlsProxySrc?: string;
  /** Optional MP4/direct sources returned by backend (only real resolutions) */
  directStreams?: DirectStreamOption[];
  /** Optional single URL (e.g., trailer MP4) */
  singleSrc?: string;
  subtitles?: SubtitleTrack[];
  preferredLang?: StreamLanguage;
  autoPlay?: boolean;
  /** Optional label for fallback server button shown on unrecoverable playback errors */
  alternateServerLabel?: string;
  onSwitchAlternateServer?: () => void;
  onFatalHlsError?: () => void;
}

export function ProVideoPlayer({
  storageKey,
  title,
  poster,
  hlsSrc,
  hlsProxySrc,
  directStreams = [],
  singleSrc,
  subtitles = [],
  preferredLang = 'hi',
  autoPlay = true,
  alternateServerLabel,
  onSwitchAlternateServer,
  onFatalHlsError,
}: ProVideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const hlsRef = useRef<{
    destroy: () => void;
    currentLevel: number;
    loadLevel: number;
    startLoad: (pos?: number) => void;
    recoverMediaError: () => void;
  } | null>(null);
  const pendingSeekRef = useRef<number>(0);
  const lastSavedRef = useRef<number>(0);
  const triedProxyRef = useRef(false);
  const hlsRetryCountRef = useRef(0);
  const onFatalHlsErrorRef = useRef(onFatalHlsError);
  onFatalHlsErrorRef.current = onFatalHlsError;

  const isHlsMode = Boolean(hlsSrc);

  // Source / quality state
  const [activeHlsUrl, setActiveHlsUrl] = useState(hlsSrc || '');
  const [hlsLevels, setHlsLevels] = useState<QualityOption[]>([]);
  const [selectedHlsLevel, setSelectedHlsLevel] = useState<number>(-1); // -1 = Auto
  const [activeHlsHeight, setActiveHlsHeight] = useState<number>(0);

  const [qualityMode, setQualityMode] = useState<'auto' | string>('auto');
  const [directIdx, setDirectIdx] = useState<number>(() => pickBestAutoDirectIndex(directStreams));
  const [useProxyFallback, setUseProxyFallback] = useState(false);

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [initialPrefs] = useState<PlayerPrefs>(loadPlayerPrefs);
  const [volume, setVolume] = useState(initialPrefs.volume);
  const [isMuted, setIsMuted] = useState(initialPrefs.muted);
  const [playbackRate, setPlaybackRate] = useState<number>(initialPrefs.rate);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [openMenu, setOpenMenu] = useState<'none' | 'quality' | 'speed' | 'captions'>('none');
  const [activeSubIdx, setActiveSubIdx] = useState<number>(-1);
  const [resumeNotice, setResumeNotice] = useState<number | null>(null);

  // Compute default subtitle index once subtitles arrive
  useEffect(() => {
    if (subtitles.length === 0) {
      setActiveSubIdx(-1);
      return;
    }
    const targetLang = preferredLang === 'orig' ? 'en' : preferredLang;
    const matchIdx = subtitles.findIndex((s) =>
      `${s.lan} ${s.lanName}`.toLowerCase().includes(targetLang)
    );
    setActiveSubIdx(matchIdx >= 0 ? matchIdx : -1);
  }, [subtitles, preferredLang]);

  // Keep active text track synced with selected subtitle index
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !video.textTracks) return;
    for (let i = 0; i < video.textTracks.length; i++) {
      video.textTracks[i].mode = i === activeSubIdx ? 'showing' : 'hidden';
    }
  }, [activeSubIdx, reloadTick]);

  const directStreamsKey = directStreams.map((s) => s.url).join('|');

  // Reset source state when the media item/source changes
  useEffect(() => {
    setActiveHlsUrl(hlsSrc || '');
    setHlsLevels([]);
    setSelectedHlsLevel(-1);
    setActiveHlsHeight(0);
    setQualityMode('auto');
    setDirectIdx(pickBestAutoDirectIndex(directStreams));
    setUseProxyFallback(false);
    setHasError(false);
    setErrorMessage('');
    setIsBuffering(true);
    triedProxyRef.current = false;
    hlsRetryCountRef.current = 0;
    const saved = loadProgress(storageKey);
    pendingSeekRef.current = saved;
    setResumeNotice(saved > 0 ? saved : null);
  }, [storageKey, hlsSrc, singleSrc, directStreamsKey]);

  // Auto-hide "Resumed from" toast after 5 seconds
  useEffect(() => {
    if (resumeNotice === null) return;
    const t = window.setTimeout(() => setResumeNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [resumeNotice]);

  // Available REAL quality choices (never fake options)
  const qualityOptions = useMemo<QualityOption[]>(() => {
    if (isHlsMode) {
      return hlsLevels;
    }
    if (directStreams.length > 0) {
      const seen = new Set<number>();
      return directStreams
        .map((ds, idx) => {
          const height = Number.parseInt(ds.resolution, 10) || 0;
          return { id: String(idx), label: height > 0 ? formatQualityLabel(height) : ds.resolution, height };
        })
        .filter((opt) => {
          if (opt.height > 0 && seen.has(opt.height)) return false;
          if (opt.height > 0) seen.add(opt.height);
          return true;
        })
        .sort((a, b) => b.height - a.height);
    }
    return [];
  }, [isHlsMode, hlsLevels, directStreams]);

  const rawActiveDirectUrl =
    singleSrc || directStreams[directIdx]?.url || directStreams[0]?.url || '';
  const activeDirectUrl =
    useProxyFallback && /^https:\/\//i.test(rawActiveDirectUrl)
      ? `/api/netmirror/direct-stream?url=${encodeURIComponent(rawActiveDirectUrl)}`
      : rawActiveDirectUrl;

  // Ensure external direct MP4 CDNs never receive a Referer header (avoids CDN 429 blocks).
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.setAttribute('referrerpolicy', 'no-referrer');
  }, [activeDirectUrl, isHlsMode, reloadTick]);

  // Attach adaptive HLS playback (dynamically imported to keep initial bundle lean)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !isHlsMode || !activeHlsUrl) return;

    let disposed = false;
    setHasError(false);
    setIsBuffering(true);

    const handleHlsFailure = () => {
      if (hlsProxySrc && !triedProxyRef.current && activeHlsUrl !== hlsProxySrc) {
        triedProxyRef.current = true;
        hlsRetryCountRef.current = 0;
        setActiveHlsUrl(hlsProxySrc);
        return;
      }
      setIsBuffering(false);
      setHasError(true);
      setErrorMessage('Adaptive stream could not load. Tap Retry or switch server.');
      onFatalHlsErrorRef.current?.();
    };

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = activeHlsUrl;
      video.playbackRate = playbackRate;
      if (autoPlay) {
        video.play().catch(() => {
          if (!disposed) setIsBuffering(false);
        });
      } else {
        setIsBuffering(false);
      }
      return;
    }

    import('hls.js')
      .then(({ default: Hls }) => {
        if (disposed || !videoRef.current) return;
        if (!Hls.isSupported()) {
          handleHlsFailure();
          return;
        }
        const conn = (
          navigator as Navigator & { connection?: { effectiveType?: string; saveData?: boolean } }
        ).connection;
        const slowNet =
          Boolean(conn?.saveData) ||
          conn?.effectiveType === 'slow-2g' ||
          conn?.effectiveType === '2g' ||
          conn?.effectiveType === '3g';

        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          progressive: true,
          startLevel: -1, // Automatic adaptive bitrate from first segment
          abrEwmaDefaultEstimate: slowNet ? 500_000 : 1_200_000,
          capLevelToPlayerSize: slowNet,
          startFragPrefetch: true,
          maxBufferLength: 20,
          maxMaxBufferLength: 45,
          backBufferLength: 30,
          fragLoadingTimeOut: 10000,
          manifestLoadingTimeOut: 8000,
          levelLoadingTimeOut: 8000,
          fragLoadingMaxRetry: 3,
          levelLoadingMaxRetry: 2,
        });
        hlsRef.current = hls;

        hls.loadSource(activeHlsUrl);
        hls.attachMedia(videoRef.current);

        hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
          if (disposed) return;
          const seen = new Set<number>();
          const levels: QualityOption[] = [];
          data.levels.forEach((lvl, idx) => {
            const h = lvl.height || 0;
            if (!h || seen.has(h)) return;
            seen.add(h);
            levels.push({ id: String(idx), label: formatQualityLabel(h), height: h });
          });
          levels.sort((a, b) => b.height - a.height);
          setHlsLevels(levels);
          setIsBuffering(false);
          if (autoPlay) {
            videoRef.current?.play().catch(() => {
              if (!disposed) setIsBuffering(false);
            });
          }
        });

        hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
          const lvl = hls.levels[data.level];
          if (lvl?.height) {
            setActiveHlsHeight(lvl.height);
          }
        });

        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal || disposed) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && hlsRetryCountRef.current < 2) {
            hlsRetryCountRef.current += 1;
            hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && hlsRetryCountRef.current < 2) {
            hlsRetryCountRef.current += 1;
            hls.recoverMediaError();
            return;
          }
          hls.destroy();
          hlsRef.current = null;
          handleHlsFailure();
        });
      })
      .catch(() => {
        if (!disposed) handleHlsFailure();
      });

    return () => {
      disposed = true;
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [isHlsMode, activeHlsUrl, hlsProxySrc, autoPlay, reloadTick]);

  // Restore saved playback position, preferences, and active subtitle track cleanly
  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    setDuration(video.duration || 0);
    video.playbackRate = playbackRate;
    video.volume = isMuted ? 0 : volume;
    video.muted = isMuted;
    if (video.textTracks) {
      for (let i = 0; i < video.textTracks.length; i++) {
        video.textTracks[i].mode = i === activeSubIdx ? 'showing' : 'hidden';
      }
    }
    if (pendingSeekRef.current > 0 && pendingSeekRef.current < (video.duration || Infinity) - 5) {
      video.currentTime = pendingSeekRef.current;
      pendingSeekRef.current = 0;
    }
    setIsBuffering(false);
    if (autoPlay && !isHlsMode) {
      video.play().catch(() => {
        setIsBuffering(false);
      });
    }
  };

  // Sync fullscreen state
  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Auto-hide controls while playing
  const scheduleHideControls = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    setControlsVisible(true);
    if (openMenu !== 'none') return;
    hideTimerRef.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) {
        setControlsVisible(false);
      }
    }, 3000);
  }, [openMenu]);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
    scheduleHideControls();
  }, [scheduleHideControls]);

  const seekBy = useCallback(
    (delta: number) => {
      const video = videoRef.current;
      if (!video || !Number.isFinite(video.duration)) return;
      video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + delta));
      scheduleHideControls();
    },
    [scheduleHideControls]
  );

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !video.muted;
    const nextVolume = !nextMuted && volume === 0 ? 0.7 : volume;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
    if (nextVolume !== volume) {
      video.volume = nextVolume;
      setVolume(nextVolume);
    }
    savePlayerPrefs({ volume: nextVolume, muted: nextMuted, rate: playbackRate });
  }, [volume, playbackRate]);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (
        videoRef.current &&
        'webkitEnterFullscreen' in videoRef.current &&
        typeof (videoRef.current as HTMLVideoElement & { webkitEnterFullscreen?: () => void })
          .webkitEnterFullscreen === 'function'
      ) {
        (
          videoRef.current as HTMLVideoElement & { webkitEnterFullscreen: () => void }
        ).webkitEnterFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }
  }, []);

  const handleSelectQuality = (optionId: string) => {
    setOpenMenu('none');
    if (isHlsMode && hlsRef.current) {
      if (optionId === 'auto') {
        hlsRef.current.currentLevel = -1;
        setSelectedHlsLevel(-1);
        setQualityMode('auto');
      } else {
        const lvlIdx = Number.parseInt(optionId, 10);
        if (Number.isFinite(lvlIdx)) {
          hlsRef.current.currentLevel = lvlIdx;
          setSelectedHlsLevel(lvlIdx);
          setQualityMode(optionId);
        }
      }
      return;
    }

    if (directStreams.length > 0) {
      const targetIdx =
        optionId === 'auto' ? pickBestAutoDirectIndex(directStreams) : Number.parseInt(optionId, 10);
      setQualityMode(optionId);
      if (Number.isFinite(targetIdx) && targetIdx !== directIdx) {
        pendingSeekRef.current = videoRef.current?.currentTime || 0;
        setHasError(false);
        setIsBuffering(true);
        setDirectIdx(targetIdx);
      }
    }
  };

  const handleSelectSpeed = (speed: number) => {
    setPlaybackRate(speed);
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
    savePlayerPrefs({ volume, muted: isMuted, rate: speed });
    setOpenMenu('none');
  };

  const handleRetry = () => {
    const current = videoRef.current?.currentTime || 0;
    if (current > 2) pendingSeekRef.current = current;
    setHasError(false);
    setErrorMessage('');
    setIsBuffering(true);
    hlsRetryCountRef.current = 0;
    triedProxyRef.current = false;
    if (isHlsMode && hlsSrc) {
      setActiveHlsUrl(hlsSrc);
    }
    setReloadTick((n) => n + 1);
  };

  // Keyboard shortcuts when player container is focused
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === ' ' || e.key.toLowerCase() === 'k') {
      e.preventDefault();
      togglePlay();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      seekBy(10);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      seekBy(-10);
    } else if (e.key.toLowerCase() === 'm') {
      e.preventDefault();
      toggleMute();
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      void toggleFullscreen();
    }
  };

  const activeQualityBadge = (() => {
    if (isHlsMode) {
      if (selectedHlsLevel === -1) {
        return activeHlsHeight > 0 ? `Auto · ${activeHlsHeight}p` : 'Auto';
      }
      return hlsLevels.find((l) => l.id === String(selectedHlsLevel))?.label || 'Auto';
    }
    const ds = directStreams[directIdx];
    const h = ds ? Number.parseInt(ds.resolution, 10) || 0 : 0;
    if (qualityMode === 'auto') return h > 0 ? `Auto · ${h}p` : 'Auto';
    return h > 0 ? formatQualityLabel(h) : ds?.resolution || 'HD';
  })();

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="region"
      aria-label={`${title} video player`}
      onKeyDown={handleKeyDown}
      onMouseMove={scheduleHideControls}
      onMouseLeave={() => {
        if (isPlaying && openMenu === 'none') setControlsVisible(false);
      }}
      onTouchStart={scheduleHideControls}
      className="group relative h-full w-full select-none overflow-hidden bg-black focus:outline-none"
    >
      <video
        ref={(el) => {
          videoRef.current = el;
          if (el) el.setAttribute('referrerpolicy', 'no-referrer');
        }}
        key={isHlsMode ? `hls-${reloadTick}` : `${activeDirectUrl}-${reloadTick}`}
        src={isHlsMode ? undefined : activeDirectUrl}
        poster={poster}
        autoPlay={autoPlay}
        playsInline
        preload="metadata"
        onClick={() => {
          setOpenMenu('none');
          togglePlay();
        }}
        onDoubleClick={() => void toggleFullscreen()}
        onLoadedMetadata={handleLoadedMetadata}
        onPlay={() => {
          setIsPlaying(true);
          setIsBuffering(false);
          scheduleHideControls();
        }}
        onPause={() => {
          setIsPlaying(false);
          setControlsVisible(true);
        }}
        onWaiting={() => setIsBuffering(true)}
        onSeeking={() => setIsBuffering(true)}
        onSeeked={() => setIsBuffering(false)}
        onCanPlay={() => {
          setIsBuffering(false);
          setHasError(false);
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          setCurrentTime(v.currentTime);
          if (v.buffered.length > 0) {
            let end = v.buffered.end(v.buffered.length - 1);
            for (let i = 0; i < v.buffered.length; i++) {
              if (v.buffered.start(i) <= v.currentTime && v.buffered.end(i) >= v.currentTime) {
                end = v.buffered.end(i);
                break;
              }
            }
            setBufferedEnd(end);
          }
          if (Date.now() - lastSavedRef.current > 4000) {
            lastSavedRef.current = Date.now();
            saveProgress(storageKey, v.currentTime, v.duration);
          }
        }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration || 0)}
        onError={() => {
          if (isHlsMode) return;
          // Auto-retry via same-origin Range proxy if direct CDN rejects Referer/Origin (e.g. 403/429)
          if (!useProxyFallback && /^https:\/\//i.test(rawActiveDirectUrl)) {
            pendingSeekRef.current = videoRef.current?.currentTime || 0;
            setUseProxyFallback(true);
            return;
          }
          // Auto-fallback to next available direct resolution before showing error
          if (!singleSrc && directIdx + 1 < directStreams.length) {
            pendingSeekRef.current = videoRef.current?.currentTime || 0;
            setUseProxyFallback(false);
            setDirectIdx((i) => i + 1);
            return;
          }
          setIsBuffering(false);
          setHasError(true);
          setErrorMessage('Video stream could not play right now.');
        }}
        className="h-full w-full bg-black object-contain"
      >
        {subtitles.map((sub, idx) => (
          <track
            key={`${sub.lan}-${idx}`}
            kind="subtitles"
            src={sub.url}
            srcLang={sub.lan}
            label={sub.lanName}
            default={idx === activeSubIdx}
          />
        ))}
      </video>

      {/* Subtle Resume Notice */}
      {resumeNotice !== null && !hasError && (
        <div className="absolute left-3 top-3 z-20 flex items-center gap-2 rounded-lg border border-white/15 bg-[#050b14]/88 px-3 py-1.5 text-xs text-slate-100 backdrop-blur-md">
          <span>Resumed from {formatTime(resumeNotice)}</span>
          <button
            type="button"
            onClick={() => {
              if (videoRef.current) videoRef.current.currentTime = 0;
              saveProgress(storageKey, 0, duration || 100);
              setResumeNotice(null);
            }}
            className="font-semibold text-[#38bdf8] hover:underline"
          >
            Restart
          </button>
        </div>
      )}

      {/* Buffering / Loading Spinner */}
      {isBuffering && !hasError && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/25">
          <Loader2 className="h-10 w-10 animate-spin text-[#0ea5e9]" />
        </div>
      )}

      {/* Big Center Play Button when Paused */}
      {!isPlaying && !isBuffering && !hasError && (
        <button
          type="button"
          onClick={togglePlay}
          aria-label={`Play ${title}`}
          className="absolute left-1/2 top-1/2 z-10 inline-flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-[#0ea5e9] text-[#04101d] shadow-2xl transition-transform hover:scale-105 hover:bg-[#38bdf8]"
        >
          <Play className="ml-0.5 h-7 w-7 fill-current" />
        </button>
      )}

      {/* Error Recovery Overlay */}
      {hasError && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#050b14]/94 px-6 text-center backdrop-blur-sm">
          <p className="text-sm font-semibold text-white">{errorMessage}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#0ea5e9] px-4 text-xs font-semibold text-[#04101d] hover:bg-[#38bdf8]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry Playback</span>
            </button>
            {alternateServerLabel && onSwitchAlternateServer && (
              <button
                type="button"
                onClick={onSwitchAlternateServer}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#0b1729] px-4 text-xs font-semibold text-white hover:border-[#0ea5e9]/60"
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span>Use {alternateServerLabel}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Professional Bottom Control Bar */}
      {!hasError && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-3 pb-2.5 pt-8 transition-opacity duration-200 sm:px-4 ${
            controlsVisible || !isPlaying || openMenu !== 'none'
              ? 'opacity-100'
              : 'pointer-events-none opacity-0'
          }`}
        >
          {/* Progress / Seek Bar with Buffered Range */}
          <div className="group/bar relative mb-2 flex h-4 cursor-pointer items-center">
            <div className="relative h-1 w-full overflow-hidden rounded-full bg-white/25 transition-all group-hover/bar:h-1.5">
              <div
                className="absolute inset-y-0 left-0 bg-white/40"
                style={{ width: `${bufferedPct}%` }}
              />
              <div
                className="absolute inset-y-0 left-0 bg-[#0ea5e9]"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <input
              type="range"
              aria-label="Seek timeline"
              min={0}
              max={duration || 100}
              step={0.5}
              value={Math.min(currentTime, duration || 100)}
              onChange={(e) => {
                const nextTime = Number(e.target.value);
                if (videoRef.current) videoRef.current.currentTime = nextTime;
                setCurrentTime(nextTime);
              }}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
          </div>

          <div className="flex items-center justify-between gap-2 text-white">
            {/* Left controls: Play/Pause, -10s, +10s, Volume, Time */}
            <div className="flex min-w-0 items-center gap-1 sm:gap-2">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? 'Pause' : 'Play'}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/15"
              >
                {isPlaying ? (
                  <Pause className="h-4 w-4 fill-current" />
                ) : (
                  <Play className="ml-0.5 h-4 w-4 fill-current" />
                )}
              </button>

              <button
                type="button"
                onClick={() => seekBy(-10)}
                aria-label="Rewind 10 seconds"
                className="hidden h-8 w-8 items-center justify-center rounded-lg hover:bg-white/15 sm:inline-flex"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => seekBy(10)}
                aria-label="Forward 10 seconds"
                className="hidden h-8 w-8 items-center justify-center rounded-lg hover:bg-white/15 sm:inline-flex"
              >
                <RotateCw className="h-4 w-4" />
              </button>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMuted ? 'Unmute' : 'Mute'}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/15"
                >
                  {isMuted || volume === 0 ? (
                    <VolumeX className="h-4 w-4" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </button>
                <input
                  type="range"
                  aria-label="Volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMuted ? 0 : volume}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setVolume(next);
                    setIsMuted(next === 0);
                    if (videoRef.current) {
                      videoRef.current.volume = next;
                      videoRef.current.muted = next === 0;
                    }
                    savePlayerPrefs({ volume: next, muted: next === 0, rate: playbackRate });
                  }}
                  className="hidden h-1 w-16 cursor-pointer accent-[#0ea5e9] sm:block"
                />
              </div>

              <span className="ml-1 whitespace-nowrap font-mono text-[11px] text-slate-200 tabular-nums sm:text-xs">
                {formatTime(currentTime)} / {formatTime(duration)}
              </span>
            </div>

            {/* Right controls: Subtitles, Speed, Real Quality Selector, Fullscreen */}
            <div className="relative flex shrink-0 items-center gap-1">
              {subtitles.length > 0 && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenMenu((m) => (m === 'captions' ? 'none' : 'captions'))}
                    aria-label="Subtitles"
                    className={`inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium hover:bg-white/15 ${
                      activeSubIdx >= 0 ? 'text-[#38bdf8]' : 'text-slate-200'
                    }`}
                  >
                    <Captions className="h-4 w-4" />
                  </button>
                  {openMenu === 'captions' && (
                    <div className="absolute bottom-10 right-0 min-w-[140px] max-h-48 overflow-y-auto rounded-xl border border-white/15 bg-[#081221]/95 p-1.5 shadow-2xl backdrop-blur-md">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveSubIdx(-1);
                          setOpenMenu('none');
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                      >
                        <span>Off</span>
                        {activeSubIdx === -1 && <Check className="h-3.5 w-3.5 text-[#0ea5e9]" />}
                      </button>
                      {subtitles.map((sub, idx) => (
                        <button
                          key={`${sub.lan}-${idx}`}
                          type="button"
                          onClick={() => {
                            setActiveSubIdx(idx);
                            setOpenMenu('none');
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                        >
                          <span className="truncate">{sub.lanName}</span>
                          {activeSubIdx === idx && (
                            <Check className="h-3.5 w-3.5 text-[#0ea5e9]" />
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Playback Speed */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu((m) => (m === 'speed' ? 'none' : 'speed'))}
                  aria-label="Playback speed"
                  className="inline-flex h-8 items-center rounded-lg px-2 font-mono text-[11px] font-semibold text-slate-100 hover:bg-white/15"
                >
                  {playbackRate}x
                </button>
                {openMenu === 'speed' && (
                  <div className="absolute bottom-10 right-0 min-w-[96px] rounded-xl border border-white/15 bg-[#081221]/95 p-1.5 shadow-2xl backdrop-blur-md">
                    {PLAYBACK_SPEEDS.map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => handleSelectSpeed(spd)}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 font-mono text-xs text-slate-200 hover:bg-white/10"
                      >
                        <span>{spd}x</span>
                        {playbackRate === spd && <Check className="h-3.5 w-3.5 text-[#0ea5e9]" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Quality Selector — ONLY shows real source resolutions */}
              {qualityOptions.length > 0 && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenMenu((m) => (m === 'quality' ? 'none' : 'quality'))}
                    aria-label="Video quality"
                    className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[11px] font-semibold text-slate-100 hover:bg-white/15"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{activeQualityBadge}</span>
                  </button>
                  {openMenu === 'quality' && (
                    <div className="absolute bottom-10 right-0 min-w-[144px] rounded-xl border border-white/15 bg-[#081221]/95 p-1.5 shadow-2xl backdrop-blur-md">
                      <button
                        type="button"
                        onClick={() => handleSelectQuality('auto')}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                      >
                        <span>Auto</span>
                        {qualityMode === 'auto' && (
                          <Check className="h-3.5 w-3.5 text-[#0ea5e9]" />
                        )}
                      </button>
                      {qualityOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleSelectQuality(opt.id)}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                        >
                          <span>{opt.label}</span>
                          {qualityMode === opt.id && (
                            <Check className="h-3.5 w-3.5 text-[#0ea5e9]" />
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg hover:bg-white/15"
              >
                {isFullscreen ? (
                  <Minimize className="h-4 w-4" />
                ) : (
                  <Maximize className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
