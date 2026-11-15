import { useEffect, useState } from 'react';
import { MapPin, Store, Mail, X, Plus, Trash2, Settings as SettingsIcon } from 'lucide-react';
import type { UserSettings } from '@/types';
import { saveSettings } from '@/utils/storage';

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
    }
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
              <input
                type="text"
                value={storeInput}
                onChange={(e) => setStoreInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addStore();
                  }
                }}
                placeholder="Add a store name..."
                className="flex-1 bg-slate-800 border border-slate-700 rounded-lg px-4 py-2.5 text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
              />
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
