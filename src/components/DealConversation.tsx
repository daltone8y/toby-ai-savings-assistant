import { useEffect, useRef, useState } from 'react';
import { MessageCircle, Mic, MicOff, Send, Volume2 } from 'lucide-react';
import type { SearchResult } from '@/types';
import { getSupabaseClient } from '@/utils/supabase';
import { getSupabaseAnonKey, getSupabaseUrl } from '@/utils/config';

type Props = { result?: SearchResult; onSearchResult?: (result: SearchResult) => void; enabled?: boolean };
type ConversationMessage = { question: string; answer: string };

interface RecognitionResultLike {
  readonly 0: { readonly transcript: string };
  readonly isFinal: boolean;
}
interface RecognitionLike {
  lang: string;
  onresult: ((event: { results: ArrayLike<RecognitionResultLike> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => RecognitionLike;
  webkitSpeechRecognition?: new () => RecognitionLike;
};

export function DealConversation({ result, onSearchResult, enabled = false }: Props) {
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState('');
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const transcriptRef = useRef('');

  useEffect(() => () => {
    recognitionRef.current?.stop();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  const speak = (answer: string) => {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(answer.replace(/\n/g, '. '));
    utterance.rate = 0.96;
    utterance.pitch = 1;
    window.speechSynthesis.speak(utterance);
  };

  const ask = async (value = question, readAloud = false) => {
    const clean = value.trim();
    if (!enabled || !clean || thinking) return;
    setThinking(true);
    setVoiceMessage('');
    setQuestion('');
    try {
      const client = getSupabaseClient();
      const [{ data: sessionData }, supabaseUrl, anonKey] = await Promise.all([
        client ? client.auth.getSession() : Promise.resolve({ data: { session: null } }),
        Promise.resolve(getSupabaseUrl()),
        Promise.resolve(getSupabaseAnonKey()),
      ]);
      const accessToken = sessionData.session?.access_token;
      if (!client || !accessToken) throw new Error('Please sign in to talk with Toby.');
      if (!supabaseUrl || !anonKey) throw new Error('Toby AI is not configured in this preview environment yet.');

      const history = messages.flatMap(message => [
        { role: 'user' as const, content: message.question },
        { role: 'assistant' as const, content: message.answer },
      ]).slice(-8);
      const response = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/functions/v1/toby-chat`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          apikey: anonKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: clean,
          history,
          currentReport: result ? {
            query: result.query,
            summary: result.summary,
            deals: result.deals.slice(0, 12).map(deal => ({
              businessName: deal.businessName,
              description: deal.description,
              estimatedSavings: deal.estimatedSavings,
              savingsConfidence: deal.savingsConfidence,
              isLocal: deal.isLocal,
              distance: deal.distance,
              verificationLabel: deal.verificationLabel,
              verificationNote: deal.verificationNote,
              offerDetails: deal.offerDetails,
              steps: deal.steps,
              expirationDate: deal.expirationDate,
              sourceName: deal.sourceName,
              sourceUrl: deal.sourceUrl,
            })),
          } : null,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Toby could not respond just now. Please try again.');
      const answer = typeof data.reply === 'string' ? data.reply : 'I hit a snag preparing that answer. Please try again.';
      setMessages(current => [...current, { question: clean, answer }]);
      if (data.searched && data.searchResult && Array.isArray(data.searchResult.deals)) {
        onSearchResult?.(data.searchResult as SearchResult);
      }
      if (readAloud) speak(answer);
    } catch (error) {
      setVoiceMessage(error instanceof Error ? error.message : 'Toby could not respond just now. Please try again.');
      setQuestion(clean);
    } finally {
      setThinking(false);
    }
  };

  const startVoice = () => {
    if (!enabled) return;
    const speechWindow = window as SpeechWindow;
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setVoiceMessage('Voice input is not supported in this browser. You can still type your question.');
      return;
    }
    setVoiceMessage('');
    transcriptRef.current = '';
    const recognition = new Recognition();
    recognition.lang = navigator.language || 'en-US';
    recognition.onresult = event => {
      let finalTranscript = '';
      for (let i = 0; i < event.results.length; i += 1) {
        if (event.results[i].isFinal) finalTranscript += `${event.results[i][0]?.transcript ?? ''} `;
      }
      transcriptRef.current = finalTranscript.trim();
    };
    recognition.onerror = () => {
      setListening(false);
      recognitionRef.current = null;
      transcriptRef.current = '';
      setVoiceMessage('I could not hear that. Please try again or type your question.');
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      const spokenQuestion = transcriptRef.current.trim();
      transcriptRef.current = '';
      if (spokenQuestion) void ask(spokenQuestion, true);
    };
    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      setListening(false);
      recognitionRef.current = null;
      transcriptRef.current = '';
      setVoiceMessage('The microphone could not start. Please try again or type your question.');
    }
  };

  return (
    <section className="max-w-3xl mx-auto mt-6 rounded-2xl border border-emerald-500/20 bg-slate-900/80 p-4 sm:p-5" aria-label="Chat with Toby about saving money">
      <div className="flex items-center gap-2 mb-2">
        <MessageCircle className="w-5 h-5 text-emerald-300" />
        <h2 className="text-base font-bold text-white">Talk to Toby</h2>
      </div>
      <p className="text-sm text-slate-400 mb-4">Ask Toby a question, tell him what you're shopping for, or ask him to dig up deals. He'll explain what the sources actually say.</p>
      {!enabled && <p role="status" className="mb-4 rounded-xl border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">Toby's conversational AI is getting its final setup. You can still search for deals above.</p>}
      <div className="flex flex-wrap gap-2 mb-4">
        {(result ? ['Which deal looks best?', 'Compare these offers', 'What should I watch out for?'] : ['What can you help me find?', 'Find me pizza deals', 'How do you work?']).map(prompt => (
          <button key={prompt} type="button" disabled={thinking || !enabled} onClick={() => void ask(prompt)} className="rounded-full border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:border-emerald-400 hover:text-white disabled:opacity-40">{prompt}</button>
        ))}
      </div>
      {messages.length > 0 && (
        <div className="space-y-3 mb-4" aria-live="polite">
          {messages.map((message, index) => (
            <div key={index} className="space-y-2">
              <p className="text-sm font-semibold text-emerald-200">You: {message.question}</p>
              <div className="rounded-xl bg-slate-800/80 p-3 text-sm text-slate-200 whitespace-pre-line">
                <p>{message.answer}</p>
                <button type="button" onClick={() => speak(message.answer)} className="mt-2 inline-flex items-center gap-1 text-xs text-emerald-300 hover:text-emerald-200"><Volume2 className="w-4 h-4" /> Read aloud</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {thinking && <p role="status" aria-live="polite" className="mb-3 text-xs text-emerald-300">Toby is thinking…</p>}
      <form onSubmit={event => { event.preventDefault(); void ask(); }} className="flex items-center gap-2">
        <input value={question} onChange={event => setQuestion(event.target.value)} disabled={thinking || !enabled} placeholder={enabled ? "Ask Toby anything about saving…" : "Chat coming soon…"} aria-label="Ask Toby a question" className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none disabled:opacity-50" />
        <button type="button" onClick={() => listening ? recognitionRef.current?.stop() : startVoice()} disabled={thinking || !enabled} aria-label={listening ? "Stop listening" : "Ask by voice"} title={listening ? "Stop listening" : "Ask by voice"} className={`rounded-xl p-3 ${listening ? "bg-red-500 text-white" : "bg-slate-800 text-emerald-300"}`}>{listening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}</button>
        <button type="submit" disabled={!enabled || !question.trim() || thinking} aria-label="Send question" className="rounded-xl bg-emerald-500 p-3 text-slate-950 disabled:opacity-40"><Send className="w-5 h-5" /></button>
      </form>
      {(listening || voiceMessage) && <p role="status" aria-live="polite" className="mt-2 text-xs text-emerald-300">{listening ? "Toby is listening… Tap the microphone again when you are finished." : voiceMessage}</p>}
    </section>
  );
}
