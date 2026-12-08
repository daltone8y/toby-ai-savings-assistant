import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Search, Sparkles, X } from 'lucide-react';

const SEARCH_PLACEHOLDER = 'What are you shopping for today?';

interface SpeechRecognitionResultLike {
  readonly 0: { readonly transcript: string };
  readonly isFinal: boolean;
}
interface SpeechRecognitionEventLike {
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

interface SearchBarProps {
  onSearch: (query: string, speakReply?: boolean) => void;
  isLoading: boolean;
  /** Pre-fills the field when the page was opened from a shared link. */
  initialValue?: string;
}

export function SearchBar({ onSearch, isLoading, initialValue = '' }: SearchBarProps) {
  const [value, setValue] = useState(initialValue);
  const [listening, setListening] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState('');
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const transcriptRef = useRef('');

  useEffect(() => () => {
    recognitionRef.current?.stop();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  const startListening = () => {
    const SpeechRecognition = (window as SpeechWindow).SpeechRecognition
      ?? (window as SpeechWindow).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setVoiceMessage('Voice input is not supported in this browser. You can still type your search.');
      return;
    }
    setVoiceMessage('');
    transcriptRef.current = '';
    const recognition = new SpeechRecognition();
    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i += 1) {
        if (event.results[i].isFinal) transcript += `${event.results[i][0].transcript} `;
      }
      transcriptRef.current = transcript.trim();
      setValue(transcript.trim());
    };
    recognition.onerror = () => {
      setListening(false);
      recognitionRef.current = null;
      transcriptRef.current = '';
      setVoiceMessage('I could not hear that. Please try again or type your search.');
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      const spokenQuery = transcriptRef.current.trim();
      if (spokenQuery && !isLoading) onSearch(spokenQuery, true);
    };
    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      setListening(false);
      recognitionRef.current = null;
      setVoiceMessage('The microphone could not start. Please try again or type your search.');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (value.trim() && !isLoading) onSearch(value.trim(), false);
  };

  return (
    <form onSubmit={handleSubmit} className="w-full max-w-3xl mx-auto">
      <div className="relative group">
        <div className="absolute -inset-0.5 bg-gradient-to-r from-emerald-500/20 via-emerald-400/30 to-emerald-500/20 rounded-2xl blur-lg opacity-60 group-focus-within:opacity-100 transition-opacity duration-500" />
        <div className="relative flex items-center bg-slate-900/90 border border-emerald-500/20 rounded-2xl shadow-2xl overflow-hidden">
          <div className="pl-4 pr-2 text-emerald-400">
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
            className="min-w-0 flex-1 bg-transparent py-5 pr-2 text-white text-base sm:text-lg placeholder:text-slate-500 focus:outline-none"
            disabled={isLoading}
          />
          {value && (
            <button
              type="button"
              onClick={() => setValue('')}
              className="px-2 text-slate-500 hover:text-slate-300 transition-colors"
              aria-label="Clear search"
            >
              <X className="w-5 h-5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => listening ? recognitionRef.current?.stop() : startListening()}
            disabled={isLoading}
            aria-label={listening ? 'Stop listening' : 'Speak to Toby'}
            title={listening ? 'Stop listening' : 'Speak to Toby'}
            className={`flex items-center justify-center w-11 h-11 rounded-xl m-1 transition-colors ${listening ? 'bg-red-500 text-white animate-pulse' : 'bg-slate-800 text-emerald-300 hover:bg-slate-700'} disabled:opacity-50`}
          >
            {listening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>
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
      {(listening || voiceMessage) && (
        <p role="status" aria-live="polite" className="mt-2 text-center text-sm text-emerald-300">
          {listening ? 'Toby is listening… Tap the microphone again when you are finished.' : voiceMessage}
        </p>
      )}
    </form>
  );
}
