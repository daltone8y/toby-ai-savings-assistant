import { useEffect, useState } from 'react';
import { Sparkles, MapPin, RefreshCw } from 'lucide-react';
import { getSupabaseClient } from '@/utils/supabase';

interface Props {
  onSearch: (query: string) => void;
}

interface MemberPreferences {
  city: string;
  state: string;
  zip_code: string | null;
  interests: string[] | null;
}

export function MyDealsPanel({ onSearch }: Props) {
  const [preferences, setPreferences] = useState<MemberPreferences | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    let latestRequest = 0;
    const load = async () => {
      const request = ++latestRequest;
      setLoading(true);
      const client = getSupabaseClient();
      if (!client) {
        if (alive && request === latestRequest) {
          setPreferences(null);
          setLoading(false);
        }
        return;
      }
      try {
        const { data: auth, error: authError } = await client.auth.getUser();
        if (authError) throw authError;
        if (!auth.user) {
          if (alive && request === latestRequest) {
            setPreferences(null);
            setLoading(false);
          }
          return;
        }
        const { data, error } = await client
          .from('profiles')
          .select('city,state,zip_code,interests')
          .eq('id', auth.user.id)
          .maybeSingle();
        if (error) throw error;
        if (alive && request === latestRequest) {
          setPreferences(data as MemberPreferences | null);
          setLoading(false);
        }
      } catch {
        if (alive && request === latestRequest) {
          setPreferences(null);
          setLoading(false);
        }
      }
    };
    const handleProfileUpdated = () => { void load(); };
    window.addEventListener('toby:profile-updated', handleProfileUpdated);
    void load();
    return () => {
      alive = false;
      window.removeEventListener('toby:profile-updated', handleProfileUpdated);
    };
  }, []);

  if (loading) return null;
  const interests = preferences?.interests ?? [];
  if (!interests.length) {
    return (
      <section className="w-full max-w-4xl mx-auto mb-8 rounded-2xl border border-emerald-500/20 bg-slate-900/80 p-5 text-left">
        <div className="flex items-center gap-2 text-emerald-300"><Sparkles className="h-5 w-5" /><h2 className="font-semibold text-white">My Deals</h2></div>
        <p className="mt-2 text-sm text-slate-400">Choose the kinds of savings you care about, and Toby can tailor your deal searches around them.</p>
        <p className="mt-3 text-xs text-slate-500">Open Account → Update profile to choose your interests.</p>
      </section>
    );
  }

  const location = [preferences?.city, preferences?.state].filter(Boolean).join(', ');
  const query = `Find the best current deals, discounts, coupons, and savings in these categories: ${interests.join(', ')}.${location ? ` Prioritize offers relevant to ${location}` : ''}. Include only offers with source links and clearly note when availability is unverified.`;

  return (
    <section className="w-full max-w-4xl mx-auto mb-8 rounded-2xl border border-emerald-500/20 bg-slate-900/80 p-5 text-left">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-emerald-300"><Sparkles className="h-5 w-5" /><h2 className="font-semibold text-white">My Deals</h2></div>
          <p className="mt-1 text-xs text-slate-400">Your savings search, personalized around your interests.</p>
        </div>
        {location && <span className="inline-flex items-center gap-1 text-xs text-slate-400"><MapPin className="h-3.5 w-3.5" />{location}</span>}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {interests.map(item => <span key={item} className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-200">{item}</span>)}
      </div>
      <p className="mt-3 text-xs text-slate-500">Toby checks these categories when you refresh your personalized deals. Each refresh uses one search from your allowance.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => onSearch(query)} className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400"><RefreshCw className="h-4 w-4" />Find my current deals</button>
        <span className="self-center text-xs text-slate-500">Change interests under Account → Update profile.</span>
      </div>
    </section>
  );
}
