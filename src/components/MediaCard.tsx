import { Bookmark, Check, Play, Star } from 'lucide-react';
import { prefetchTitle } from '../lib/api';
import type { MediaItem } from '../types/media';
import { MediaImage } from './MediaImage';

interface MediaCardProps {
  item: MediaItem;
  isSaved: boolean;
  onSelect: (item: MediaItem) => void;
  onToggleWatchlist: (item: MediaItem) => void;
}

export function MediaCard({ item, isSaved, onSelect, onToggleWatchlist }: MediaCardProps) {
  const typeLabel = item.mediaType === 'tv' ? 'Series' : 'Movie';

  return (
    <article
      onMouseEnter={() => prefetchTitle(item)}
      onPointerDown={() => prefetchTitle(item)}
      className="group relative flex flex-col"
    >
      <div className="relative aspect-[3/4] w-full overflow-hidden rounded-xl border border-white/10 bg-[#0d1829] transition-all duration-200 ease-out group-hover:-translate-y-1 group-hover:border-[#0ea5e9]/60 group-hover:shadow-[0_14px_30px_rgba(0,0,0,0.55)]">
        <button
          type="button"
          onClick={() => onSelect(item)}
          className="block h-full w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9]"
          aria-label={`Play ${item.title}`}
        >
          <MediaImage
            src={item.backdropPath}
            alt={item.title}
            mediaType={item.mediaType}
            variant="poster"
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#050b14]/90 via-[#050b14]/15 to-transparent"
          />

          {/* Friendly center play affordance on hover */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 inline-flex h-12 w-12 items-center justify-center rounded-full bg-[#0ea5e9]/95 text-[#04101d] opacity-0 shadow-lg transition-all duration-200 group-hover:opacity-100 group-hover:scale-105"
          >
            <Play className="h-5 w-5 fill-current ml-0.5" />
          </span>
        </button>

        {/* Quick watchlist toggle */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleWatchlist(item);
          }}
          aria-label={isSaved ? `Remove ${item.title} from watchlist` : `Save ${item.title} to watchlist`}
          className={`absolute top-2.5 right-2.5 inline-flex h-9 w-9 items-center justify-center rounded-full border backdrop-blur-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9] ${
            isSaved
              ? 'border-[#0ea5e9] bg-[#0ea5e9] text-[#04101d]'
              : 'border-white/20 bg-[#050b14]/70 text-slate-200 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover:bg-[#0ea5e9] hover:text-[#04101d]'
          }`}
        >
          {isSaved ? <Check className="h-4 w-4" /> : <Bookmark className="h-4 w-4" />}
        </button>

        {/* Bottom rating overlay */}
        {item.voteAverage !== '—' && (
          <span className="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex items-center gap-1 rounded-md bg-[#050b14]/75 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white backdrop-blur-sm tabular-nums">
            <Star className="h-3 w-3 fill-[#f5c518] text-[#f5c518]" />
            {item.voteAverage}
          </span>
        )}
      </div>

      {/* Unboxed title & metadata below poster */}
      <div className="mt-2.5 px-0.5">
        <button
          type="button"
          onClick={() => onSelect(item)}
          className="text-left font-display text-sm font-semibold text-slate-100 hover:text-[#38bdf8] transition-colors line-clamp-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9] rounded"
        >
          {item.title}
        </button>

        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-400 truncate">
          <span>{typeLabel}</span>
          {item.releaseYear && (
            <>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span className="font-mono tabular-nums">{item.releaseYear}</span>
            </>
          )}
          {item.country && (
            <>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span className="truncate">{item.country}</span>
            </>
          )}
        </div>
      </div>
    </article>
  );
}
