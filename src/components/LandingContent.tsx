import { Check, QrCode, Search, Share2, BadgePercent } from 'lucide-react';
import { TobyLoginMascot } from '@/components/TobyLoginMascot';

// Plan details mirror PaywallModal.tsx and the Terms of Service:
// 10 free searches with no expiration, then optional Plus at $7.99/month or $59.99/year (50 searches per month).
const BENEFITS = [
  { icon: Search, title: 'Search deals by what you shop for', text: 'Pick categories like groceries, restaurants, gas, travel and pets, and Toby digs through coupons, local deals and rebates for you.' },
  { icon: QrCode, title: 'Scan a QR code at the register', text: 'Open a deal on your phone and scan it at checkout. No printing, no screenshots.' },
  { icon: Share2, title: 'Share finds with Toby Friends', text: 'Send a great deal to friends and family so everyone stops overpaying.' },
  { icon: BadgePercent, title: 'Go beyond coupon codes', text: 'Find rebates, cash-back offers, rewards and other ways to save on purchases.' },
];

const scrollToSignup = () => {
  document.getElementById('toby-auth')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
};

interface HeroProps { onCreateAccount: () => void; }

export function LandingHero({ onCreateAccount }: HeroProps) {
  return (
    <div className="relative text-center lg:text-left">
      <div className="pointer-events-none absolute -inset-8 -z-10 rounded-[2.5rem] bg-emerald-400/[0.06] blur-3xl" aria-hidden="true" />
      <div className="flex flex-col items-center gap-6 sm:gap-7 lg:flex-row lg:items-start lg:gap-8">
        <div className="relative shrink-0 rounded-[2rem] border border-emerald-400/20 bg-gradient-to-br from-emerald-400/10 via-slate-900 to-slate-950 p-2 shadow-[0_24px_70px_rgba(16,185,129,0.12)]">
          <TobyLoginMascot size={184} className="rounded-[1.5rem]" />
        </div>
        <div className="max-w-xl">
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-emerald-400">Your savings sidekick</p>
          <h1 className="mt-3 text-3xl sm:text-4xl lg:text-[2.8rem] font-extrabold leading-[1.08] tracking-tight">Stop overpaying. Let Toby dig up deals on anything.</h1>
          <p className="mt-4 text-base sm:text-lg text-slate-300 leading-relaxed">Tell Toby what you&rsquo;re shopping for. He digs through coupons, local deals, rebates and rewards to help you find a better price before you buy.</p>
        </div>
      </div>
      <ul className="mt-6 space-y-2 text-left max-w-md mx-auto lg:mx-0">
        {BENEFITS.slice(0, 3).map(({ title }) => (
          <li key={title} className="flex items-start gap-2.5 text-sm text-slate-200">
            <span className="mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-emerald-500/20"><Check className="h-3 w-3 text-emerald-400" /></span>{title}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => { onCreateAccount(); scrollToSignup(); }}
        className="mt-6 rounded-lg bg-emerald-500 hover:bg-emerald-400 px-6 py-3 font-bold text-slate-950 transition-colors"
      >
        Create free account
      </button>
      <p className="mt-2 text-xs text-slate-400">10 free searches per account &middot; no expiration &middot; no card required</p>
    </div>
  );
}

export function LandingDetails() {
  return (
    <>
      <section aria-labelledby="how-toby-helps" className="mx-auto w-full max-w-5xl px-5 py-12">
        <h2 id="how-toby-helps" className="text-center text-2xl font-bold">How Toby helps you save</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {BENEFITS.map(({ icon: Icon, title, text }) => (
            <div key={title} className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
              <Icon className="h-6 w-6 text-emerald-400" aria-hidden="true" />
              <h3 className="mt-3 font-semibold text-white">{title}</h3>
              <p className="mt-1 text-sm text-slate-400">{text}</p>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="toby-pricing" className="mx-auto w-full max-w-5xl px-5 pb-12">
        <h2 id="toby-pricing" className="text-center text-2xl font-bold">Simple pricing</h2>
        <p className="mt-2 text-center text-sm text-slate-400">Start free. Upgrade only if you choose &mdash; there&rsquo;s no automatic charge.</p>
        <div className="mt-6 grid gap-4 md:grid-cols-3">
          <div className="rounded-2xl border border-emerald-500/50 bg-slate-900 p-5">
            <h3 className="font-semibold text-white">Free access</h3>
            <p className="mt-2 text-3xl font-bold text-emerald-400">$0</p>
            <ul className="mt-3 space-y-1.5 text-sm text-slate-300">
              <li>10 free searches per account</li><li>No expiration</li><li>No card required</li>
            </ul>
            <button type="button" onClick={scrollToSignup} className="mt-4 w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 py-2.5 font-bold text-slate-950 transition-colors">Start free</button>
          </div>
          <div className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
            <h3 className="font-semibold text-white">Monthly</h3>
            <p className="mt-2 text-3xl font-bold text-white">$7.99<span className="text-base font-normal text-slate-400"> / month</span></p>
            <ul className="mt-3 space-y-1.5 text-sm text-slate-300">
              <li>50 successful searches per month</li><li>Cancel anytime</li>
            </ul>
          </div>
          <div className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
            <h3 className="flex items-center gap-2 font-semibold text-white">Annual <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-xs font-medium text-emerald-300">Save $35.89</span></h3>
            <p className="mt-2 text-3xl font-bold text-white">$59.99<span className="text-base font-normal text-slate-400"> / year</span></p>
            <ul className="mt-3 space-y-1.5 text-sm text-slate-300">
              <li>50 successful searches per month</li><li>Save $35.89 vs. paying monthly</li>
            </ul>
          </div>
        </div>
        <p className="mt-4 text-center text-xs text-slate-500">Toby searches the web in real time and cannot guarantee that deals are still active. Always verify offers with the merchant before purchasing.</p>
      </section>

      <footer className="border-t border-slate-800 px-5 py-6 text-center text-sm text-slate-400">
        <nav className="flex items-center justify-center gap-5" aria-label="Footer">
          <a href="/privacy" className="hover:text-white">Privacy Policy</a>
          <a href="/terms" className="hover:text-white">Terms of Service</a>
        </nav>
        <p className="mt-2 text-xs text-slate-500">&copy; {new Date().getFullYear()} Toby Digs Deals</p>
      </footer>
    </>
  );
}
