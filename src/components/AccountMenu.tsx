import { useEffect, useState } from 'react';
import { ChevronDown, UserRound, Settings, LogOut, X, Users, CreditCard, Mail } from 'lucide-react';
import { FriendsPanel } from '@/components/FriendsPanel';
import { getSupabaseClient } from '@/utils/supabase';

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
  username?: string | null;
}

const INTEREST_OPTIONS = ['Groceries & food', 'Restaurants & takeout', 'Clothing & shoes', 'Electronics & technology', 'Home & furniture', 'Beauty & personal care', 'Health & fitness', 'Automotive', 'Travel & hotels', 'Entertainment', 'Kids & family', 'Pets', 'Gas & transportation'];

interface AccountMenuProps {
  onSearchSettings: () => void;
}

export function AccountMenu({ onSearchSettings }: AccountMenuProps) {
  const client = getSupabaseClient();
  const [open, setOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [profileLoadFailed, setProfileLoadFailed] = useState(false);
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [streetAddress, setStreetAddress] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [gender, setGender] = useState('');
  const [ageGroup, setAgeGroup] = useState('');
  const [interests, setInterests] = useState<string[]>([]);
  const [bio, setBio] = useState('');
  const [avatarPreview, setAvatarPreview] = useState('');
  const [photoUploading, setPhotoUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // Keep the underlying app from scrolling while the full-screen profile page is open.
  useEffect(() => {
    if (!profileOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [profileOpen]);

  const editProfile = async () => {
    setOpen(false);
    setProfileOpen(true);
    setLoading(true);
    setError('');
    setMessage('');
    setProfileLoadFailed(false);
    if (!client) {
      setError('Account services are unavailable. Please refresh and try again.');
      setProfileLoadFailed(true);
      setLoading(false);
      return;
    }
    try {
      const { data: auth, error: authError } = await client.auth.getUser();
      if (authError) throw authError;
      if (!auth.user) throw new Error('Please sign in again to edit your profile.');
      setEmail(auth.user.email ?? '');
      const { data, error: profileError } = await client
        .from('profiles')
        .select('first_name,last_name,city,state,street_address,display_name,gender,age_group,interests,bio,avatar_url,username')
        .eq('id', auth.user.id)
        .maybeSingle();
      if (profileError) throw profileError;
      const profile = data as Profile | null;
      setFirstName(profile?.first_name ?? '');
      setLastName(profile?.last_name ?? '');
      setCity(profile?.city ?? '');
      setState(profile?.state ?? '');
      setStreetAddress(profile?.street_address ?? '');
      setDisplayName(profile?.display_name ?? '');
      setUsername(profile?.username ?? '');
      setGender(profile?.gender ?? '');
      setAgeGroup(profile?.age_group ?? '');
      setInterests(profile?.interests ?? []);
      setBio(profile?.bio ?? '');
      if (profile?.avatar_url) {
        const { data: photo } = await client.storage.from('toby-profile-photos').createSignedUrl(profile.avatar_url, 3600);
        setAvatarPreview(photo?.signedUrl ?? '');
      } else setAvatarPreview('');
      setProfileLoadFailed(false);
    } catch (err) {
      setProfileLoadFailed(true);
      setError(err instanceof Error ? err.message : 'Could not load your profile.');
    } finally {
      setLoading(false);
    }
  };

  const uploadProfilePhoto = async (file?: File) => {
    if (!client || !file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Choose a JPG, PNG, or WebP image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Your photo must be 5 MB or smaller.');
      return;
    }
    setPhotoUploading(true);
    setError('');
    try {
      const { data: auth } = await client.auth.getUser();
      if (!auth.user) throw new Error('Please sign in again to upload a photo.');
      const { data: existingProfile, error: existingProfileError } = await client
        .from('profiles')
        .select('avatar_url')
        .eq('id', auth.user.id)
        .maybeSingle();
      if (existingProfileError) throw existingProfileError;
      const previousPath = typeof existingProfile?.avatar_url === 'string' ? existingProfile.avatar_url : null;
      const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      const path = `${auth.user.id}/${crypto.randomUUID()}.${extension}`;
      const { error: uploadError } = await client.storage.from('toby-profile-photos').upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw uploadError;
      const { error: saveError } = await client.from('profiles').update({ avatar_url: path, updated_at: new Date().toISOString() }).eq('id', auth.user.id);
      if (saveError) {
        try {
          await client.storage.from('toby-profile-photos').remove([path]);
        } catch {
          // Best-effort cleanup must not hide the profile-save error.
        }
        throw saveError;
      }
      const { data: photo } = await client.storage.from('toby-profile-photos').createSignedUrl(path, 3600);
      setAvatarPreview(photo?.signedUrl ?? '');
      if (previousPath && previousPath !== path && previousPath.startsWith(`${auth.user.id}/`)) {
        let cleanupFailed = false;
        try {
          const { error: cleanupError } = await client.storage.from('toby-profile-photos').remove([previousPath]);
          cleanupFailed = Boolean(cleanupError);
        } catch {
          cleanupFailed = true;
        }
        setMessage(cleanupFailed
          ? 'Profile photo updated. The previous photo could not be cleaned up.'
          : 'Profile photo updated.');
      } else {
        setMessage('Profile photo updated.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload your photo.');
    } finally {
      setPhotoUploading(false);
    }
  };

  const saveProfile = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!client) return;
    if (profileLoadFailed) {
      setError('Your profile could not be loaded. Close this panel and reopen it before saving.');
      return;
    }
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const { data: auth, error: authError } = await client.auth.getUser();
      if (authError) throw authError;
      if (!auth.user) throw new Error('Please sign in again to save your profile.');
      const values = {
        id: auth.user.id,
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        city: city.trim(),
        state: state.trim(),
        street_address: streetAddress.trim() || null,
        display_name: displayName.trim() || null,
        username: username.trim() ? username.trim().toLowerCase() : null,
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
      window.dispatchEvent(new Event('toby:profile-updated'));
      setMessage('Your profile has been updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your profile could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const manageSubscription = async () => {
    setOpen(false);
    if (!client) {
      window.alert('Account services are unavailable. Please refresh and try again.');
      return;
    }
    setOpeningPortal(true);
    try {
      const { data, error: portalError } = await client.functions.invoke('create-customer-portal-session');
      if (portalError) throw portalError;
      if (typeof data?.url !== 'string' || !data.url.startsWith('https://billing.stripe.com/')) {
        throw new Error(data?.error || 'Subscription management is not available for this account yet.');
      }
      window.location.assign(data.url);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Could not open subscription management. Please try again.');
    } finally {
      setOpeningPortal(false);
    }
  };

  const signOut = async () => {
    setOpen(false);
    if (!client) return;
    const { error: signOutError } = await client.auth.signOut();
    if (signOutError) setError(signOutError.message);
  };
  const contactSupport = () => {
    setOpen(false);
    const subject = encodeURIComponent('Toby Digs Deals support');
    const body = encodeURIComponent(
      'Hi Toby Support,\n\nI need help with:\n\nWhat happened?\n\nWhat I expected:\n\nDevice/browser (optional):\n',
    );
    window.location.href = `mailto:tobydigsdeals@gmail.com?subject=${subject}&body=${body}`;
  };


  return (
    <>
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpen(value => !value)}
          aria-expanded={open}
          aria-haspopup="menu"
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-2 text-sm font-medium text-slate-200 hover:border-emerald-500/50 hover:text-white"
        >
          <UserRound className="h-4 w-4" />
          <span>Account</span>
          <ChevronDown className="h-4 w-4" />
        </button>
        {open && (
          <>
            <button type="button" aria-label="Close account menu" className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)} />
            <div role="menu" className="absolute right-0 z-50 mt-2 w-56 rounded-xl border border-slate-700 bg-slate-900 p-2 shadow-2xl">
              <button role="menuitem" type="button" onClick={() => void editProfile()} className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm text-slate-200 hover:bg-slate-800">
                <UserRound className="h-4 w-4 text-emerald-400" /> Update profile
              </button>
              <button role="menuitem" type="button" onClick={() => { setOpen(false); setFriendsOpen(true); }} className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm text-slate-200 hover:bg-slate-800">
                <Users className="h-4 w-4 text-emerald-400" /> Toby Friends
              </button>
              <button role="menuitem" type="button" onClick={() => { setOpen(false); onSearchSettings(); }} className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm text-slate-200 hover:bg-slate-800">
                <Settings className="h-4 w-4 text-emerald-400" /> Search preferences
              </button>
              <button role="menuitem" type="button" disabled={openingPortal} onClick={() => void manageSubscription()} className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-60">
                <CreditCard className="h-4 w-4 text-emerald-400" /> {openingPortal ? 'Opening billing…' : 'Manage subscription'}
              </button>
              <button role="menuitem" type="button" onClick={contactSupport} className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm text-slate-200 hover:bg-slate-800">
                <Mail className="h-4 w-4 text-emerald-400" /> Report a problem
              </button>
              <div className="my-1 border-t border-slate-800" />
              <button role="menuitem" type="button" onClick={() => void signOut()} className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm text-red-300 hover:bg-slate-800">
                <LogOut className="h-4 w-4" /> Sign out
              </button>
            </div>
          </>
        )}
      </div>

      {friendsOpen && <FriendsPanel onClose={() => setFriendsOpen(false)} />}

      {profileOpen && (
        <div className="fixed inset-0 z-[60] h-[100dvh] w-full overflow-y-auto overscroll-y-contain bg-slate-950">
          <form onSubmit={saveProfile} className="min-h-full w-full space-y-4 bg-slate-900 px-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] pt-4 sm:px-6 sm:pt-6">
            <div className="sticky top-0 z-10 -mx-4 flex items-center justify-between border-b border-slate-800 bg-slate-900/95 px-4 py-3 backdrop-blur-sm sm:-mx-6 sm:px-6">
              <h2 className="text-lg font-semibold text-white">Your Toby account</h2>
              <button type="button" aria-label="Close profile" onClick={() => setProfileOpen(false)} className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white"><X className="h-5 w-5" /></button>
            </div>
            {loading ? <p className="py-8 text-center text-sm text-slate-400">Loading your profile…</p> : (
              <>
                <label className="block text-sm text-slate-300">Account email
                  <input type="email" value={email} readOnly className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800/60 p-3 text-slate-400" />
                  <span className="mt-1 block text-xs text-slate-500">To change your login email, contact Toby support for now.</span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-sm text-slate-300">First name<input required value={firstName} onChange={e => setFirstName(e.target.value)} autoComplete="given-name" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white" /></label>
                  <label className="text-sm text-slate-300">Last name<input required value={lastName} onChange={e => setLastName(e.target.value)} autoComplete="family-name" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white" /></label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-sm text-slate-300">City<input required value={city} onChange={e => setCity(e.target.value)} autoComplete="address-level2" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white" /></label>
                  <label className="text-sm text-slate-300">State<input required value={state} onChange={e => setState(e.target.value)} autoComplete="address-level1" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white" /></label>
                </div>
                <label className="block text-sm text-slate-300">Street address <span className="text-slate-500">(optional)</span>
                  <input value={streetAddress} onChange={e => setStreetAddress(e.target.value)} autoComplete="street-address" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white" />
                </label>
                <div className="space-y-3 rounded-xl border border-slate-700 bg-slate-800/40 p-4">
                  <h3 className="font-semibold text-white">Personal details <span className="text-xs font-normal text-slate-500">optional</span></h3>
                  <label className="block text-sm text-slate-300">Display name<input value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder="Name friends will see later" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white" /></label>
                  <label className="block text-sm text-slate-300">Toby username <span className="text-slate-500">(for friends to find you)</span>
                    <input value={username} onChange={e => setUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, '').slice(0,24))} minLength={3} maxLength={24} placeholder="example_user" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white" />
                    <span className="mt-1 block text-xs text-slate-500">3–24 letters, numbers, or underscores. Must be unique.</span>
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="text-sm text-slate-300">Gender
                      <select value={gender} onChange={e => setGender(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white">
                        <option value="">Not specified</option><option value="male">Male</option><option value="female">Female</option><option value="prefer_not_to_say">Prefer not to say</option>
                      </select>
                    </label>
                    <label className="text-sm text-slate-300">Age group
                      <select value={ageGroup} onChange={e => setAgeGroup(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white">
                        <option value="">Not specified</option><option value="under_18">Under 18</option><option value="18_24">18–24</option><option value="25_34">25–34</option><option value="35_44">35–44</option><option value="45_54">45–54</option><option value="55_64">55–64</option><option value="65_plus">65+</option>
                      </select>
                    </label>
                  </div>
                  <div className="space-y-2">
                    <span className="block text-sm text-slate-300">Profile picture</span>
                    <div className="flex items-center gap-3">
                      {avatarPreview ? <img src={avatarPreview} alt="Your profile" className="h-16 w-16 rounded-full object-cover border border-slate-600" /> : <div className="h-16 w-16 rounded-full bg-slate-700 flex items-center justify-center text-slate-400"><UserRound className="h-7 w-7" /></div>}
                      <label className="cursor-pointer rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-200 hover:border-emerald-500/50">
                        {photoUploading ? 'Uploading…' : 'Choose photo'}
                        <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={photoUploading} onChange={e => { const file = e.target.files?.[0]; void uploadProfilePhoto(file); e.currentTarget.value = ''; }} />
                      </label>
                    </div>
                    <p className="text-xs text-slate-500">JPG, PNG, or WebP · max 5 MB. Only you can access this photo for now.</p>
                  </div>
                  <label className="block text-sm text-slate-300">Bio <span className="text-slate-500">(optional)</span><textarea value={bio} onChange={e => setBio(e.target.value)} maxLength={500} rows={4} placeholder="Tell the Toby community a little about yourself…" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-white" /><span className="mt-1 block text-right text-xs text-slate-500">{bio.length}/500 characters</span></label>
                </div>
                <div className="space-y-3 rounded-xl border border-slate-700 bg-slate-800/40 p-4">
                  <div><h3 className="font-semibold text-white">What deals interest you?</h3><p className="text-xs text-slate-500">Choose any categories. Toby can use these to personalize your deal suggestions.</p></div>
                  <div className="grid grid-cols-2 gap-2">
                    {INTEREST_OPTIONS.map(option => (
                      <label key={option} className="flex items-center gap-2 rounded-lg bg-slate-800 p-2 text-xs text-slate-200">
                        <input type="checkbox" checked={interests.includes(option)} onChange={e => setInterests(current => e.target.checked ? [...current, option] : current.filter(item => item !== option))} className="accent-emerald-500" />
                        {option}
                      </label>
                    ))}
                  </div>
                </div>
                {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
                {message && <p role="status" className="text-sm text-emerald-300">{message}</p>}
                <button disabled={saving || profileLoadFailed || loading} className="w-full rounded-lg bg-emerald-500 py-3 font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60">{saving ? 'Saving…' : 'Save profile'}</button>
              </>
            )}
          </form>
        </div>
      )}
    </>
  );
}
