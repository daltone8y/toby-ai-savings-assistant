import { useCallback, useEffect, useState } from 'react';
import { Users, UserPlus, Check, X, Ban, RefreshCw } from 'lucide-react';
import { getSupabaseClient } from '@/utils/supabase';

interface MemberHit { id: string; username: string; display_name: string; city: string; state: string; }

function safeExternalUrl(value?: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}
interface Connection extends MemberHit { friendship_id: string; member_id: string; status: string; direction: string; }
interface SharedDeal { share_id: string; sender_username: string; sender_name: string; deal_snapshot: { businessName?: string; description?: string; destinationUrl?: string; estimatedSavings?: number | null; expirationDate?: string | null; }; shared_at: string; }

export function FriendsPanel({ onClose }: { onClose: () => void }) {
  const client = getSupabaseClient();
  const [username, setUsername] = useState('');
  const [found, setFound] = useState<MemberHit | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [sharedDeals, setSharedDeals] = useState<SharedDeal[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!client) return;
    const { data, error: loadError } = await client.rpc('list_toby_connections');
    if (loadError) { setError(loadError.message); return; }
    setConnections((data ?? []) as Connection[]);
    const { data: shared, error: shareError } = await client.rpc('list_toby_shared_deals');
    if (shareError) { setError(shareError.message); return; }
    setSharedDeals((shared ?? []) as SharedDeal[]);
  }, [client]);

  useEffect(() => { void refresh(); }, [refresh]);

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!client || username.trim().length < 3) return;
    setBusy(true); setError(''); setMessage(''); setFound(null);
    try {
      const { data, error: lookupError } = await client.rpc('search_toby_member', { search_username: username.trim() });
      if (lookupError) throw lookupError;
      const match = Array.isArray(data) ? data[0] : data;
      if (!match) setMessage('No Toby member found with that username.');
      else setFound(match as MemberHit);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not search members.'); }
    finally { setBusy(false); }
  };

  const sendRequest = async () => {
    if (!client || !found) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const { data: auth } = await client.auth.getUser();
      if (!auth.user) throw new Error('Please sign in again.');
      const { error: sendError } = await client.from('toby_friendships').insert({ requester_id: auth.user.id, addressee_id: found.id });
      if (sendError) throw sendError;
      setMessage('Friend request sent.');
      setFound(null); setUsername('');
      await refresh();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not send request.'); }
    finally { setBusy(false); }
  };

  const respond = async (item: Connection, status: 'accepted' | 'declined') => {
    if (!client) return;
    setBusy(true); setError(''); setMessage('');
    const { error: updateError } = await client.from('toby_friendships').update({ status, updated_at: new Date().toISOString() }).eq('id', item.friendship_id);
    if (updateError) setError(updateError.message);
    else { setMessage(status === 'accepted' ? 'Friend added.' : 'Request declined.'); await refresh(); }
    setBusy(false);
  };

  const block = async (item: Connection) => {
    if (!client || !window.confirm(`Block @${item.username}? They will no longer be able to find you or share deals with you.`)) return;
    setBusy(true); setError('');
    const { data: auth } = await client.auth.getUser();
    if (!auth.user) { setError('Please sign in again.'); setBusy(false); return; }
    const { error: blockError } = await client.from('toby_blocks').insert({ blocker_id: auth.user.id, blocked_id: item.member_id });
    if (blockError && !blockError.message.toLowerCase().includes('duplicate')) setError(blockError.message);
    else { setMessage('Member blocked.'); await refresh(); }
    setBusy(false);
  };

  const friends = connections.filter(item => item.status === 'accepted');
  const incoming = connections.filter(item => item.status === 'pending' && item.direction === 'incoming');
  const outgoing = connections.filter(item => item.status === 'pending' && item.direction === 'outgoing');

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm">
      <section className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2"><Users className="h-5 w-5 text-emerald-400" /><h2 className="text-lg font-semibold text-white">Toby Friends</h2></div>
          <button type="button" onClick={onClose} aria-label="Close friends" className="rounded-lg p-2 text-slate-400 hover:bg-slate-800"><X className="h-5 w-5" /></button>
        </header>
        <form onSubmit={search} className="space-y-2">
          <label className="block text-sm text-slate-300">Find a friend by username</label>
          <div className="flex gap-2"><input value={username} onChange={e=>setUsername(e.target.value.replace(/^@/,''))} minLength={3} maxLength={24} placeholder="Enter Toby username" className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-800 p-3 text-white" /><button disabled={busy || username.trim().length<3} className="rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-slate-950 disabled:opacity-50">Search</button></div>
        </form>
        {found && <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3"><div><p className="font-medium text-white">{found.display_name}</p><p className="text-xs text-slate-400">@{found.username} · {[found.city,found.state].filter(Boolean).join(', ')}</p></div><button type="button" disabled={busy} onClick={()=>void sendRequest()} className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950"><UserPlus className="h-4 w-4"/>Add</button></div>}
        {message && <p role="status" className="text-sm text-emerald-300">{message}</p>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <div className="space-y-2"><div className="flex items-center justify-between"><h3 className="font-semibold text-white">Friend requests</h3><button type="button" onClick={()=>void refresh()} className="text-slate-400 hover:text-white" aria-label="Refresh"><RefreshCw className="h-4 w-4"/></button></div>
          {incoming.length===0 && outgoing.length===0 && <p className="text-sm text-slate-500">No pending requests.</p>}
          {incoming.map(item=><div key={item.friendship_id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-800 p-3"><div><p className="text-sm text-white">{item.display_name}</p><p className="text-xs text-slate-400">@{item.username} wants to connect</p></div><div className="flex gap-1"><button type="button" disabled={busy} onClick={()=>void respond(item,'accepted')} aria-label="Accept request" className="rounded-lg bg-emerald-500 p-2 text-slate-950"><Check className="h-4 w-4"/></button><button type="button" disabled={busy} onClick={()=>void respond(item,'declined')} aria-label="Decline request" className="rounded-lg bg-slate-700 p-2 text-white"><X className="h-4 w-4"/></button></div></div>)}
          {outgoing.map(item=><p key={item.friendship_id} className="rounded-lg bg-slate-800 p-3 text-sm text-slate-400">Request sent to @{item.username}</p>)}
        </div>
        <div className="space-y-2"><h3 className="font-semibold text-white">Deals shared with you ({sharedDeals.length})</h3>
          {sharedDeals.length===0 && <p className="text-sm text-slate-500">Deals your friends send you will show up here.</p>}
          {sharedDeals.map(item=>{
            const destinationUrl = safeExternalUrl(item.deal_snapshot.destinationUrl);
            return <article key={item.share_id} className="space-y-2 rounded-lg bg-slate-800 p-3">
            <p className="text-xs text-slate-400">From {item.sender_name} (@{item.sender_username})</p>
            <h4 className="text-sm font-semibold text-white">{item.deal_snapshot.businessName ?? 'Shared deal'}</h4>
            {item.deal_snapshot.description && <p className="text-xs text-slate-300">{item.deal_snapshot.description}</p>}
            {typeof item.deal_snapshot.estimatedSavings === 'number' && <p className="text-xs text-emerald-300">Estimated savings: ${item.deal_snapshot.estimatedSavings.toFixed(2)}</p>}
            {item.deal_snapshot.expirationDate && <p className="text-xs text-slate-400">Offer date: {item.deal_snapshot.expirationDate}</p>}
            {destinationUrl && <a href={destinationUrl} target="_blank" rel="noopener noreferrer" className="inline-block text-xs text-emerald-300 underline">Open deal</a>}
          </article>;
          })}
        </div>
        <div className="space-y-2"><h3 className="font-semibold text-white">Your friends ({friends.length})</h3>
          {friends.length===0 && <p className="text-sm text-slate-500">Friends you add will appear here.</p>}
          {friends.map(item=><div key={item.friendship_id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-800 p-3"><div><p className="text-sm text-white">{item.display_name}</p><p className="text-xs text-slate-400">@{item.username} · {[item.city,item.state].filter(Boolean).join(', ')}</p></div><button type="button" disabled={busy} onClick={()=>void block(item)} className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-2 text-xs text-slate-400 hover:text-red-300"><Ban className="h-3.5 w-3.5"/>Block</button></div>)}
        </div>
        <p className="text-xs text-slate-500">Your full name, email, street address, age, and gender are not shown in member search.</p>
      </section>
    </div>
  );
}
