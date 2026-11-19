import { useState } from 'react';
import { Search, Sparkles, X } from 'lucide-react';

const SEARCH_PLACEHOLDER = 'What are you shopping for today?';

interface SearchBarProps {
  onSearch: (query: string) => void;
  isLoading: boolean;
  /** Pre-fills the field when the page was opened from a shared link. */
  initialValue?: string;
}

export function SearchBar({ onSearch, isLoading, initialValue = '' }: SearchBarProps) {
  const [value, setValue] = useState(initialValue);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (value.trim() && !isLoading) {
      onSearch(value.trim());
    }
  };

  return (
    <form onSubmit={handleSubmit} className="w-full max-w-3xl mx-auto">
      <div className="relative group">
        <div className="absolute -inset-0.5 bg-gradient-to-r from-emerald-500/20 via-emerald-400/30 to-emerald-500/20 rounded-2xl blur-lg opacity-60 group-focus-within:opacity-100 transition-opacity duration-500" />
        <div className="relative flex items-center bg-slate-900/90 border border-emerald-500/20 rounded-2xl shadow-2xl overflow-hidden">
          <div className="pl-5 pr-3 text-emerald-400">
            <Sparkles className="w-5 h-5" />
          </div>
          <input
            type="search"
            name="toby-search"
            role="searchbox"
            aria-label="Search for deals"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={SEARCH_PLACEHOLDER}
            className="flex-1 bg-transparent py-5 pr-4 text-white text-base sm:text-lg placeholder:text-slate-500 focus:outline-none"
            disabled={isLoading}
          />
          {value && (
            <button
              type="button"
              onClick={() => setValue('')}
              className="pr-2 text-slate-500 hover:text-slate-300 transition-colors"
              aria-label="Clear search"
            >
              <X className="w-5 h-5" />
            </button>
          )}
          <button
            type="submit"
            disabled={isLoading || !value.trim()}
            className="flex items-center gap-2 bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-700 disabled:text-slate-500 text-slate-900 font-semibold px-4 sm:px-6 py-3 m-2 rounded-xl transition-all duration-200 active:scale-95 disabled:cursor-not-allowed"
          >
            {isLoading ? (
              <div className="w-5 h-5 border-2 border-slate-400 border-t-slate-900 rounded-full animate-spin" />
            ) : (
              <Search className="w-5 h-5" />
            )}
            <span className="hidden sm:inline">{isLoading ? 'Searching' : 'Search'}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
