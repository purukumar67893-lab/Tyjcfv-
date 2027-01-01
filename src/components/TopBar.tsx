import { Menu, Search, Shuffle, X } from 'lucide-react';
import { useState } from 'react';

export type NavSection = 'home' | 'movies' | 'series' | 'explore' | 'watchlist';

interface TopBarProps {
  activeSection: NavSection;
  watchlistCount: number;
  onNavigate: (section: NavSection) => void;
  onOpenSearch: () => void;
  onOpenPicks: () => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'movies', label: 'Movies' },
  { id: 'series', label: 'Web Series' },
  { id: 'explore', label: 'Explore' },
  { id: 'watchlist', label: 'Watchlist' },
];

export function TopBar({
  activeSection,
  watchlistCount,
  onNavigate,
  onOpenSearch,
  onOpenPicks,
}: TopBarProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleNavClick = (section: NavSection) => {
    onNavigate(section);
    setMobileMenuOpen(false);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-white/8 bg-[#050b14]/92 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-6 px-4 sm:px-8 lg:px-12">
        {/* Zone 1: Clean Boflix wordmark */}
        <a
          href="#home"
          onClick={(e) => {
            e.preventDefault();
            handleNavClick('home');
          }}
          className="inline-flex items-center gap-2 font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9] rounded"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#0ea5e9] text-[#04101d] font-bold text-sm"
          >
            B
          </span>
          <span>Boflix</span>
        </a>

        {/* Zone 2: Clean single-line text links */}
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-7">
          {NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            const label =
              item.id === 'watchlist' && watchlistCount > 0
                ? `${item.label} (${watchlistCount})`
                : item.label;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`relative py-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9] rounded ${
                  isActive ? 'text-white' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[17px] h-0.5 rounded-full bg-[#0ea5e9]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Quick Picks & Search actions */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenPicks}
            aria-label="Shuffle movie or series recommendation"
            title="Shuffle — pick something to watch"
            className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[#0ea5e9]/45 bg-[#0ea5e9]/12 px-3 sm:px-3.5 text-xs sm:text-sm font-semibold text-sky-200 transition-colors duration-150 hover:bg-[#0ea5e9]/25 hover:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9]"
          >
            <Shuffle className="h-4 w-4 shrink-0 text-[#0ea5e9]" aria-hidden="true" />
            <span className="hidden sm:inline">Shuffle</span>
          </button>

          <button
            type="button"
            onClick={onOpenSearch}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[#0ea5e9] px-3.5 sm:px-4 text-sm font-semibold text-[#04101d] transition-colors duration-150 hover:bg-[#38bdf8] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9]"
          >
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Search</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileMenuOpen}
            className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/12 bg-[#0d1829] text-slate-200 md:hidden hover:bg-[#162742] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0ea5e9]"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile navigation drawer */}
      {mobileMenuOpen && (
        <nav
          aria-label="Mobile navigation"
          className="border-t border-white/8 bg-[#081221] px-4 py-3 md:hidden"
        >
          <div className="flex flex-wrap gap-2">
            {NAV_ITEMS.map((item) => {
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavClick(item.id)}
                  className={`min-h-[42px] rounded-xl px-3.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                    isActive
                      ? 'bg-[#0ea5e9] text-[#04101d] font-semibold'
                      : 'bg-[#0f1f36] text-slate-200 hover:bg-[#172e4e]'
                  }`}
                >
                  {item.id === 'watchlist' && watchlistCount > 0
                    ? `${item.label} (${watchlistCount})`
                    : item.label}
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </header>
  );
}
