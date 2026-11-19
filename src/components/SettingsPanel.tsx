import { useEffect, useState } from 'react';
import { MapPin, Store, Mail, X, Plus, Trash2, Settings as SettingsIcon } from 'lucide-react';
import type { UserSettings } from '@/types';
import { saveSettings } from '@/utils/storage';

const STORE_SUGGESTIONS = [
  'Walmart', 'Target', 'Amazon', 'Costco', 'Sam\'s Club', 'Aldi', 'Publix', 'Kroger',
  'Winn-Dixie', 'Whole Foods Market', 'Trader Joe\'s', 'CVS', 'Walgreens', 'Home Depot',
  'Lowe\'s', 'Best Buy', 'Kohl\'s', 'Macy\'s', 'Old Navy', 'Nike', 'Pizza Hut',
  'Domino\'s', 'Papa Johns', 'McDonald\'s', 'Taco Bell', 'Chick-fil-A', 'DoorDash', 'Uber Eats',
];

interface SettingsPanelProps {
  open: boolean;
  settings: UserSettings;
  onClose: () => void;
  onSaved: (settings: UserSettings) => void;
}

export function SettingsPanel({ open, onClose, onSaved, settings }: SettingsPanelProps) {
  const [zipCode, setZipCode] = useState('');
  const [storeInput, setStoreInput] = useState('');
  const [favoriteStores, setFavoriteStores] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [activeSuggestion, setActiveSuggestion] = useState(-1);

  useEffect(() => {
    if (open) {
      setZipCode(settings.zipCode);
      setFavoriteStores(settings.favoriteStores);
      setEmail(settings.email);
      setStoreInput('');
    }
  }, [open, settings]);

  const addStore = () => {
    const trimmed = storeInput.trim();
    if (trimmed && !favoriteStores.includes(trimmed)) {
      setFavoriteStores([...favoriteStores, trimmed]);
      setStoreInput('');
      setActiveSuggestion(-1);
    }
  };

  const storeSuggestions = storeInput.trim().length > 0
    ? STORE_SUGGESTIONS.filter((store) =>
        store.toLowerCase().includes(storeInput.trim().toLowerCase()) &&
        !favoriteStores.some((saved) => saved.toLowerCase() === store.toLowerCase()),
      ).slice(0, 6)
    : [];

  const selectStore = (store: string) => {
    if (!favoriteStores.some((saved) => saved.toLowerCase() === store.toLowerCase())) {
      setFavoriteStores((current) => [...current, store]);
    }
    setStoreInput('');
    setActiveSuggestion(-1);
  };

  const removeStore = (store: string) => {
    setFavoriteStores(favoriteStores.filter((s) => s !== store));
  };

  const handleSave = () => {
    const settings: UserSettings = { zipCode: zipCode.trim(), favoriteStores, email: email.trim() };
    saveSettings(settings);
    onSaved(settings);
    onClose();
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade-in">
      <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-md animate-scale-in max-h-[90vh] overflow-y-auto scrollbar-thin">
        <div className="flex items-center justify-between p-5 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <SettingsIcon className="w-5 h-5 text-emerald-400" />
            <h2 className="text-lg font-semibold text-white">Your Savings Profile</h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-slate-300 mb-2">
              <MapPin className="w-4 h-4 text-emerald-400" /> Zip Code
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={5}
              value={zipCode}
              onChange={(e) => setZipCode(e.target.value.replace(/\D/g, ''))}
              placeholder="90210"
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-4 py-2.5 text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
            />
            <p className="text-xs text-slate-500 mt-1.5">Used to find deals near you.</p>
          </div>

          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-slate-300 mb-2">
              <Store className="w-4 h-4 text-emerald-400" /> Favorite Local Stores
            </label>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type="text"
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded={storeSuggestions.length > 0}
                  aria-controls="favorite-store-suggestions"
                  value={storeInput}
                  onChange={(e) => { setStoreInput(e.target.value); setActiveSuggestion(-1); }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' && storeSuggestions.length) {
                      e.preventDefault();
                      setActiveSuggestion((current) => Math.min(current + 1, storeSuggestions.length - 1));
                    } else if (e.key === 'ArrowUp' && storeSuggestions.length) {
                      e.preventDefault();
                      setActiveSuggestion((current) => Math.max(current - 1, 0));
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      if (activeSuggestion >= 0 && storeSuggestions[activeSuggestion]) selectStore(storeSuggestions[activeSuggestion]);
                      else addStore();
                    } else if (e.key === 'Escape') {
                      setActiveSuggestion(-1);
                    }
                  }}
                  placeholder="Start typing a store..."
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-4 py-2.5 text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
                />
                {storeSuggestions.length > 0 && (
                  <div id="favorite-store-suggestions" role="listbox" className="absolute left-0 right-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-slate-700 bg-slate-800 shadow-xl">
                    {storeSuggestions.map((store, index) => (
                      <button
                        key={store}
                        type="button"
                        role="option"
                        aria-selected={activeSuggestion === index}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectStore(store)}
                        className={`block w-full px-4 py-2.5 text-left text-sm text-slate-200 hover:bg-slate-700 ${activeSuggestion === index ? 'bg-slate-700' : ''}`}
                      >
                        {store}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                onClick={addStore}
                className="bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-400 rounded-lg px-3 transition-colors"
              >
                <Plus className="w-5 h-5" />
              </button>
            </div>
            {favoriteStores.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-3">
                {favoriteStores.map((store) => (
                  <span
                    key={store}
                    className="inline-flex items-center gap-1.5 bg-slate-800 border border-slate-700 rounded-full px-3 py-1 text-sm text-slate-200"
                  >
                    {store}
                    <button onClick={() => removeStore(store)} className="text-slate-500 hover:text-red-400 transition-colors">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-slate-300 mb-2">
              <Mail className="w-4 h-4 text-emerald-400" /> Email
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-4 py-2.5 text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
            />
            <p className="text-xs text-slate-500 mt-1.5">Used to email you deals you find.</p>
          </div>
        </div>

        <div className="p-5 border-t border-slate-800">
          <button
            type="button"
            aria-label="Save savings preferences"
            onClick={handleSave}
            className="w-full bg-emerald-500 hover:bg-emerald-400 text-slate-900 font-semibold py-2.5 rounded-lg transition-colors active:scale-95"
          >
            Save Profile
          </button>
        </div>
      </div>
    </div>
  );
}
