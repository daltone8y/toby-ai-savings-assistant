import { FormEvent, ReactNode, useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { Eye, EyeOff } from 'lucide-react';
import { getSupabaseClient } from '@/utils/supabase';
import { LandingHero, LandingDetails } from '@/components/LandingContent';
import { TobyTurnstile } from '@/components/TobyTurnstile';

interface Profile {
  first_name: string;
  last_name: string;
  city: string;
  state: string;
  street_address: string | null;
  display_name?: string | null;
  gender?: string | null;
  age_group?: string | null;
  interests?: string[] | null;
  bio?: string | null;
  avatar_url?: string | null;
}

const INTEREST_OPTIONS = ['Groceries & food', 'Restaurants & takeout', 'Clothing & shoes', 'Electronics & technology', 'Home & furniture', 'Beauty & personal care', 'Health & fitness', 'Automotive', 'Travel & hotels', 'Entertainment', 'Kids & family', 'Pets', 'Gas & transportation'];

interface Props { children: ReactNode; }

export function TobyAccessGate({ children }: Props) {
  const client = useMemo(() => getSupabaseClient(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [checking, setChecking] = useState(true);
  const [saving, setSaving] = useState(false);
  const [profileLoadFailed, setProfileLoadFailed] = useState(false);
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot' | 'reset'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [streetAddress, setStreetAddress] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [gender, setGender] = useState('');
  const [ageGroup, setAgeGroup] = useState('');
  const [interests, setInterests] = useState<string[]>([]);
  const [bio, setBio] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [captchaLoadError, setCaptchaLoadError] = useState(false);
  const [captchaRetryKey, setCaptchaRetryKey] = useState(0);

  useEffect(() => {
    setCaptchaToken('');
    setCaptchaLoadError(false);
    setCaptchaResetKey(value => value + 1);
    setCaptchaRetryKey(value => value + 1);
  }, [mode]);

  useEffect(() => {
    if (!client) { setChecking(false); return; }
    let alive = true;
    let activeUserId: string | null = null;
    let profileRequest = 0;
    const loadProfile = async (userId: string) => {
      const requestId = ++profileRequest;
      const { data, error: profileError } = await client
        .from('profiles')
        .select('first_name,last_name,city,state,street_address,display_name,gender,age_group,interests,bio,avatar_url')
        .eq('id', userId)
        .maybeSingle();
      if (!alive || activeUserId !== userId || requestId !== profileRequest) return;
      if (profileError) {
        setProfileLoadFailed(true);
        setError('We could not load your Toby profile. Please try again before saving changes.');
        setChecking(false);
        return;
      }
      const saved = data as Profile | null;
      setProfileLoadFailed(false);
      setProfile(saved);
      if (saved) {
        setFirstName(saved.first_name || '');
        setLastName(saved.last_name || '');
        setCity(saved.city || '');
        setState(saved.state || '');
        setStreetAddress(saved.street_address || '');
        setDisplayName(saved.display_name || '');
        setGender(saved.gender || '');
        setAgeGroup(saved.age_group || '');
        setInterests(saved.interests || []);
        setBio(saved.bio || '');
      } else {
        setFirstName('');
        setLastName('');
        setCity('');
        setState('');
        setStreetAddress('');
        setDisplayName('');
        setGender('');
        setAgeGroup('');
        setInterests([]);
        setBio('');
      }
      setChecking(false);
    };

    void client.auth.getSession().then(({ data, error: sessionError }) => {
      if (!alive) return;
      if (sessionError) setError('We could not restore your sign-in. Please sign in again.');
      const current = data.session;
      activeUserId = current?.user.id ?? null;
      setSession(current);
      if (current?.user) void loadProfile(current.user.id);
      else setChecking(false);
    });

    const { data: listener } = client.auth.onAuthStateChange((event, nextSession) => {
      if (!alive) return;
      const nextUserId = nextSession?.user.id ?? null;
      if (nextUserId !== activeUserId) {
        setProfile(null);
        setFirstName('');
        setLastName('');
        setCity('');
        setState('');
        setStreetAddress('');
        setDisplayName('');
        setGender('');
        setAgeGroup('');
        setInterests([]);
        setBio('');
        setProfileLoadFailed(false);
      }
      activeUserId = nextUserId;
      setSession(nextSession);
      setError('');
      if (event === 'PASSWORD_RECOVERY') {
        setMode('reset');
        setChecking(false);
        return;
      }
      if (nextSession?.user) {
        setChecking(true);
        // Defer Supabase reads until after the auth callback returns. Calling
        // another Supabase API from inside onAuthStateChange can deadlock.
        queueMicrotask(() => { void loadProfile(nextSession.user.id); });
      } else {
        setProfile(null);
        setFirstName('');
        setLastName('');
        setCity('');
        setState('');
        setStreetAddress('');
        setProfileLoadFailed(false);
        setChecking(false);
      }
    });
    return () => { alive = false; listener.subscription.unsubscribe(); };
  }, [client]);

  const submitAuth = async (event: FormEvent) => {
    event.preventDefault();
    if (!client) return;
    if (mode !== 'reset' && !captchaToken) {
      setError('Please complete the security check before continuing.');
      return;
    }
    setError(''); setMessage(''); setSaving(true);
    try {
      if (mode === 'forgot') {
        const { error: authError } = await client.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/`, captchaToken });
        if (authError) throw authError;
        setMessage('If an account exists for that email, a password reset link has been sent. Check your inbox.');
      } else if (mode === 'reset') {
        const { error: authError } = await client.auth.updateUser({ password });
        if (authError) throw authError;
        setPassword('');
        setMode('signin');
        setMessage('Password updated successfully. You can continue into Toby.');
      } else if (mode === 'signup') {
        const { data, error: authError } = await client.auth.signUp({ email: email.trim(), password, options: { captchaToken } });
        if (authError) throw authError;
        if (!data.session) setMessage('Check your email for the confirmation link, then return here to sign in.');
        else setMessage('Account created. Finish your Toby profile below.');
      } else {
        const { error: authError } = await client.auth.signInWithPassword({ email: email.trim(), password, options: { captchaToken } });
        if (authError) throw authError;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in could not be completed.');
    } finally {
      setSaving(false);
      setCaptchaToken('');
      setCaptchaResetKey(value => value + 1);
    }
  };

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (!client || !session?.user || profileLoadFailed) return;
    setError(''); setMessage(''); setSaving(true);
    try {
      const values = {
        id: session.user.id,
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        city: city.trim(),
        state: state.trim(),
        street_address: streetAddress.trim() || null,
        display_name: displayName.trim() || null,
        gender: gender || null,
        age_group: ageGroup || null,
        interests,
        bio: bio.trim() || null,
        updated_at: new Date().toISOString(),
      };
      if (!values.first_name || !values.last_name || !values.city || !values.state) {
        throw new Error('Enter your first name, last name, city, and state before saving.');
      }
      const { error: saveError } = await client.from('profiles').upsert(values, { onConflict: 'id' });
      if (saveError) throw saveError;
      setProfile(values);
      setMessage('Your profile is saved. Toby is ready.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your profile could not be saved.');
    } finally { setSaving(false); }
  };

  if (!client) return (
    <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6">
      <div className="max-w-md text-center"><h1 className="text-2xl font-bold mb-3">Toby needs a connection</h1>
        <p className="text-slate-300">Supabase URL and public anon key are not configured for this deployment.</p></div>
    </div>
  );

  if (mode === 'reset') return (
    <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-5">
      <form onSubmit={submitAuth} className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 space-y-4">
        <h1 className="text-2xl font-bold text-center">Choose a new password</h1>
        <p className="text-slate-400 text-sm text-center">Enter a new password for your Toby account.</p>
        <label className="block text-sm text-slate-300">New password
          <span className="relative mt-1 block">
            <input required minLength={8} type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)} className="w-full rounded-lg bg-slate-800 border border-slate-700 p-3 pr-12 text-white" />
            <button type="button" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-white">{showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}</button>
          </span>
        </label>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {message && <p className="text-sm text-emerald-300">{message}</p>}
        <button disabled={saving} className="w-full rounded-lg bg-emerald-500 disabled:opacity-60 py-3 font-bold text-slate-950">{saving ? 'Saving…' : 'Save new password'}</button>
      </form>
    </div>
  );

  if (checking) return <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center">Loading Toby…</div>;

  if (!session) return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col">
      <main className="mx-auto grid w-full max-w-5xl flex-1 items-center gap-10 px-5 py-10 lg:grid-cols-2 lg:py-16">
      <LandingHero onCreateAccount={() => { setMode('signup'); setError(''); setMessage(''); }} />
      <form id="toby-auth" onSubmit={submitAuth} className="w-full max-w-md justify-self-center rounded-2xl border border-slate-700 bg-slate-900 p-6 space-y-4">
        <div className="text-center"><h2 className="text-2xl font-bold">Welcome to Toby</h2>
          <p className="text-slate-400 mt-2">Sign in or create your free account to start finding savings.</p>
          {mode === 'signup' && <p className="text-sm text-emerald-200 mt-3">Start with 10 free searches. No expiration. No card required. No automatic charge — upgrade only if you choose.</p>}
        </div>
        {mode !== 'forgot' && <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => {setMode('signup');setError('');setMessage('');}} className={mode === 'signup' ? 'rounded-lg bg-emerald-500 text-slate-950 py-2 font-semibold' : 'rounded-lg bg-slate-800 py-2 text-slate-300'}>Create account</button>
          <button type="button" onClick={() => {setMode('signin');setError('');setMessage('');}} className={mode === 'signin' ? 'rounded-lg bg-emerald-500 text-slate-950 py-2 font-semibold' : 'rounded-lg bg-slate-800 py-2 text-slate-300'}>Sign in</button>
        </div>}
        <label className="block text-sm text-slate-300">Email<input required type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white" /></label>
        {mode !== 'forgot' && <label className="block text-sm text-slate-300">Password
          <span className="relative mt-1 block">
            <input required minLength={8} type={showPassword ? 'text' : 'password'} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} value={password} onChange={e=>setPassword(e.target.value)} className="w-full rounded-lg bg-slate-800 border border-slate-700 p-3 pr-12 text-white" />
            <button type="button" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-white">{showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}</button>
          </span>
          {mode === 'signup' && <span className="text-xs text-slate-500">At least 8 characters.</span>}
        </label>}
        <TobyTurnstile
          key={captchaResetKey}
          onVerify={setCaptchaToken}
          onError={() => setCaptchaLoadError(true)}
          retryKey={captchaRetryKey}
        />
        {captchaLoadError && (
          <div role="alert" aria-live="assertive" className="space-y-2 text-center text-sm text-red-300">
            <p>The security check couldn't load. Check your connection and try again.</p>
            <button
              type="button"
              onClick={() => {
                setCaptchaLoadError(false);
                setCaptchaToken('');
                setCaptchaRetryKey(value => value + 1);
              }}
              className="rounded-lg border border-red-300/40 px-3 py-2 text-red-200 hover:bg-slate-800"
            >
              Retry security check
            </button>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {message && <p className="text-sm text-emerald-300">{message}</p>}
        <button disabled={saving || !captchaToken} className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 py-3 font-bold text-slate-950">{saving ? 'Please wait…' : mode === 'signup' ? 'Create free account' : mode === 'forgot' ? 'Send reset link' : 'Sign in'}</button>
        {mode === 'signin' && <button type="button" onClick={() => {setMode('forgot');setError('');setMessage('');}} className="w-full text-sm text-emerald-300 py-1">Forgot password?</button>}
        {mode === 'forgot' && <button type="button" onClick={() => {setMode('signin');setError('');setMessage('');}} className="w-full text-sm text-slate-400 py-1">Back to sign in</button>}
      </form>
      </main>
      <LandingDetails />
    </div>
  );

  const complete = Boolean(profile?.first_name?.trim() && profile?.last_name?.trim() && profile?.city?.trim() && profile?.state?.trim());
  if (!complete) return (
    <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-5">
      <form onSubmit={saveProfile} className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-6 space-y-4">
        <h1 className="text-2xl font-bold">Let's set up your Toby profile</h1>
        <p className="text-slate-400 text-sm">Your name and city help Toby find relevant local savings. Street address is optional and never required.</p>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-sm text-slate-300">First name<input required value={firstName} onChange={e=>setFirstName(e.target.value)} autoComplete="given-name" className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white" /></label>
          <label className="text-sm text-slate-300">Last name<input required value={lastName} onChange={e=>setLastName(e.target.value)} autoComplete="family-name" className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white" /></label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-sm text-slate-300">City<input required value={city} onChange={e=>setCity(e.target.value)} autoComplete="address-level2" className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white" /></label>
          <label className="text-sm text-slate-300">State<input required value={state} onChange={e=>setState(e.target.value)} autoComplete="address-level1" placeholder="e.g. FL" className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white" /></label>
        </div>
        <label className="block text-sm text-slate-300">Street address <span className="text-slate-500">(optional)</span><input value={streetAddress} onChange={e=>setStreetAddress(e.target.value)} autoComplete="street-address" className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white" /></label>
        <div className="space-y-3 rounded-xl border border-slate-700 bg-slate-800/40 p-4">
          <h2 className="font-semibold text-white">Make Toby more personal <span className="text-xs font-normal text-slate-500">optional</span></h2>
          <label className="block text-sm text-slate-300">Display name<input value={displayName} onChange={e=>setDisplayName(e.target.value)} placeholder="What should we call you?" className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white" /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm text-slate-300">Gender<select value={gender} onChange={e=>setGender(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white"><option value="">Not specified</option><option value="male">Male</option><option value="female">Female</option><option value="prefer_not_to_say">Prefer not to say</option></select></label>
            <label className="text-sm text-slate-300">Age group<select value={ageGroup} onChange={e=>setAgeGroup(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white"><option value="">Not specified</option><option value="under_18">Under 18</option><option value="18_24">18–24</option><option value="25_34">25–34</option><option value="35_44">35–44</option><option value="45_54">45–54</option><option value="55_64">55–64</option><option value="65_plus">65+</option></select></label>
          </div>
          <label className="block text-sm text-slate-300">Short bio<textarea value={bio} onChange={e=>setBio(e.target.value)} maxLength={240} rows={2} placeholder="A little about you…" className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 p-3 text-white" /></label>
        </div>
        <div className="space-y-3 rounded-xl border border-slate-700 bg-slate-800/40 p-4">
          <div><h2 className="font-semibold text-white">What deals interest you?</h2><p className="text-xs text-slate-500">Choose as many as you like. You can change these later.</p></div>
          <div className="grid grid-cols-2 gap-2">
            {INTEREST_OPTIONS.map(option => <label key={option} className="flex items-center gap-2 rounded-lg bg-slate-800 p-2 text-xs text-slate-200"><input type="checkbox" checked={interests.includes(option)} onChange={e=>setInterests(current=>e.target.checked?[...current,option]:current.filter(item=>item!==option))} className="accent-emerald-500" />{option}</label>)}
          </div>
          <p className="text-xs text-slate-500">All personal details and interests are optional. You can skip this section.</p>
        </div>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {message && <p className="text-sm text-emerald-300">{message}</p>}
        <button disabled={saving} className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 py-3 font-bold text-slate-950">{saving ? 'Saving…' : 'Save profile and continue'}</button>
        <button type="button" onClick={() => void client.auth.signOut()} className="w-full text-sm text-slate-400 py-2">Sign out</button>
      </form>
    </div>
  );

  return <>{children}</>;
}
