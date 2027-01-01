import { Bookmark, Check, Play, Star } from 'lucide-react';
import { prefetchTitle } from '../lib/api';
import { GENERATED_ASSETS } from '../lib/constants';
import type { MediaDetail, MediaItem } from '../types/media';
import { MediaImage } from './MediaImage';

interface HeroSpotlightProps {
  featured: MediaDetail | null;
  totalCatalogCount: number;
  genreCount: number;
  collectionCount: number;
  isSaved: boolean;
  onOpenDetail: (item: MediaItem) => void;
  onToggleWatchlist: (item: MediaItem) => void;
}

export function HeroSpotlight({
  featured,
  totalCatalogCount,
  genreCount,
  collectionCount,
  isSaved,
  onOpenDetail,
  onToggleWatchlist,
}: HeroSpotlightProps) {
  const title = featured?.title || 'Curated Cinema & Prestige Web Series';
  const typeLabel = featured?.mediaType === 'tv' ? 'Web Series' : 'Movie';
  const metadataParts = [
    typeLabel,
    featured?.releaseYear,
    featured?.country,
    'Hindi & English',
    featured?.genres?.slice(0, 2).join(' / '),
  ].filter(Boolean);

  return (
    <section aria-label="Featured spotlight" className="border-b border-white/8 bg-[#050b14]">
      <div className="mx-auto max-w-[1440px] px-4 pt-5 pb-7 sm:px-8 lg:px-12 lg:pt-7 lg:pb-9">
        {/* Dominant focal hero frame */}
        <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#0b1729] shadow-[0_20px_60px_rgba(0,0,0,0.45)]">
          <div className="grid lg:grid-cols-12 items-stretch min-h-[390px] lg:min-h-[460px]">
            {/* Left content column */}
            <div className="relative z-10 flex flex-col justify-end p-6 sm:p-9 lg:col-span-6 lg:p-11 bg-gradient-to-t lg:bg-gradient-to-r from-[#050b14] via-[#050b14]/92 to-[#050b14]/60 lg:to-transparent">
              <p className="text-xs font-semibold tracking-wide text-[#38bdf8] mb-2.5">
                Featured Now
              </p>

              <h1
                className="font-display font-bold tracking-tight text-white max-w-2xl"
                style={{ fontSize: 'clamp(1.9rem, 3.6vw, 3.15rem)', lineHeight: 1.08 }}
              >
                {title}
              </h1>

              <div className="mt-3.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-slate-300">
                {featured?.voteAverage && featured.voteAverage !== '—' && (
                  <span className="inline-flex items-center gap-1 font-mono font-semibold text-white tabular-nums">
                    <Star className="h-3.5 w-3.5 fill-[#f5c518] text-[#f5c518]" />
                    {featured.voteAverage}
                  </span>
                )}
                {metadataParts.map((part, idx) => (
                  <span key={`${part}-${idx}`} className="inline-flex items-center gap-2.5">
                    {(idx > 0 || (featured?.voteAverage && featured.voteAverage !== '—')) && (
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                    )}
                    <span>{part}</span>
                  </span>
                ))}
              </div>

              <p className="mt-3.5 max-w-xl text-sm sm:text-base leading-relaxed text-slate-300 line-clamp-3">
                {featured?.description ||
                  'Browse and watch movies, Bollywood hits, South Indian cinema, and web series with fast Hindi & English servers.'}
              </p>

              <div className="mt-6 flex flex-wrap items-center gap-3">
                {featured && (
                  <>
                    <button
                      type="button"
                      onMouseEnter={() => prefetchTitle(featured)}
                      onPointerDown={() => prefetchTitle(featured)}
                      onClick={() => onOpenDetail(featured)}
                      className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-[#0ea5e9] px-6 py-2.5 text-sm font-semibold text-[#04101d] shadow-lg transition-colors duration-150 hover:bg-[#38bdf8] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9]"
                    >
                      <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                      <span>Watch Now</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleWatchlist(featured)}
                      className="inline-flex min-h-[46px] items-center gap-2 rounded-xl border border-white/15 bg-[#0f1f36]/90 px-4 py-2.5 text-sm font-medium text-slate-100 transition-colors duration-150 hover:bg-[#172e4e] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                    >
                      {isSaved ? (
                        <Check className="h-4 w-4 text-[#0ea5e9]" aria-hidden="true" />
                      ) : (
                        <Bookmark className="h-4 w-4" aria-hidden="true" />
                      )}
                      <span>{isSaved ? 'Saved' : 'Watchlist'}</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Right visual frame */}
            <div className="relative min-h-[220px] lg:col-span-6 lg:h-full">
              <MediaImage
                src={featured?.backdropPath || GENERATED_ASSETS.heroBackdrop}
                alt={title}
                mediaType={featured?.mediaType || 'movie'}
                variant="backdrop"
                priority
                className="h-full w-full object-cover"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#050b14] via-transparent to-transparent lg:bg-gradient-to-r lg:from-[#050b14] lg:via-[#050b14]/20 lg:to-transparent"
              />
            </div>
          </div>
        </div>

        {/* Full-width 4-column summary strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-white/8 bg-[#0b1729] px-4 py-3.5 sm:px-5">
            <p className="text-xs font-medium text-slate-400">Movies &amp; Series</p>
            <p className="mt-1 font-mono text-lg sm:text-xl font-semibold text-white tabular-nums">
              {totalCatalogCount.toLocaleString()}
            </p>
          </div>
          <div className="rounded-xl border border-white/8 bg-[#0b1729] px-4 py-3.5 sm:px-5">
            <p className="text-xs font-medium text-slate-400">Genres</p>
            <p className="mt-1 font-mono text-lg sm:text-xl font-semibold text-white tabular-nums">
              {genreCount || 40}
            </p>
          </div>
          <div className="rounded-xl border border-white/8 bg-[#0b1729] px-4 py-3.5 sm:px-5">
            <p className="text-xs font-medium text-slate-400">Collections</p>
            <p className="mt-1 font-mono text-lg sm:text-xl font-semibold text-white tabular-nums">
              {collectionCount || 8}
            </p>
          </div>
          <div className="rounded-xl border border-white/8 bg-[#0b1729] px-4 py-3.5 sm:px-5">
            <p className="text-xs font-medium text-slate-400">Languages</p>
            <p className="mt-1 text-base sm:text-lg font-semibold text-[#38bdf8]">
              Hindi · English
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
