import { useState } from 'react';
import { Share2, Twitter, Facebook, Link2, Check } from 'lucide-react';

interface ShareBarProps {
  query: string;
  totalSavings: number;
}

export function ShareBar({ query, totalSavings }: ShareBarProps) {
  const [copied, setCopied] = useState(false);

  const shareText = `I just saved $${totalSavings.toFixed(2)} using Toby, the AI savings search engine! Search any item and Toby digs up the best deals. Check it out:`;
  const shareUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const tweetUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(shareUrl)}`;
  const facebookUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}&quote=${encodeURIComponent(shareText)}`;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for older browsers
      const textArea = document.createElement('textarea');
      textArea.value = shareUrl;
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="flex flex-col sm:flex-row items-center gap-3 bg-slate-900/60 border border-slate-800 rounded-xl px-4 py-3 mt-6 animate-slide-up">
      <div className="flex items-center gap-2 text-sm text-slate-400">
        <Share2 className="w-4 h-4 text-emerald-400" />
        <span className="font-medium">Share your savings find:</span>
      </div>
      <div className="flex items-center gap-2">
        <a
          href={tweetUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 bg-slate-800/80 hover:bg-slate-700 border border-slate-700 hover:border-emerald-500/30 text-slate-300 hover:text-white text-xs font-medium px-3 py-2 rounded-lg transition-all active:scale-95"
          aria-label="Share on X/Twitter"
        >
          <Twitter className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Post on X</span>
        </a>
        <a
          href={facebookUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 bg-slate-800/80 hover:bg-slate-700 border border-slate-700 hover:border-emerald-500/30 text-slate-300 hover:text-white text-xs font-medium px-3 py-2 rounded-lg transition-all active:scale-95"
          aria-label="Share on Facebook"
        >
          <Facebook className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Share on Facebook</span>
        </a>
        <button
          onClick={handleCopyLink}
          className="flex items-center gap-1.5 bg-slate-800/80 hover:bg-slate-700 border border-slate-700 hover:border-emerald-500/30 text-slate-300 hover:text-white text-xs font-medium px-3 py-2 rounded-lg transition-all active:scale-95"
          aria-label="Copy link"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden sm:inline text-emerald-400">Copied!</span>
            </>
          ) : (
            <>
              <Link2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Copy Link</span>
            </>
          )}
        </button>
      </div>
      <span className="text-xs text-slate-600 sm:ml-auto hidden md:block">
        Searched: "{query}"
      </span>
    </div>
  );
}
