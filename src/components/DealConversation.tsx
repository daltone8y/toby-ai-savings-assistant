import { useEffect, useRef, useState } from 'react';
import { MessageCircle, Mic, MicOff, Send, Volume2 } from 'lucide-react';
import type { SearchResult } from '@/types';

type Props = { result: SearchResult };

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

function money(value?: number): string {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? `about $${value.toFixed(2)}`
    : 'not stated by the source';
}

function answerQuestion(question: string, result: SearchResult): string {
  const q = question.toLowerCase();
  const deals = result.deals;
  if (!deals.length) return "I don't have any deals in this report to compare yet. Try a new search and I'll take another look.";
  const sorted = [...deals].sort((a, b) => (b.estimatedSavings ?? -1) - (a.estimatedSavings ?? -1));
  if (/best|which one|top deal|recommend|worth it|save the most/.test(q)) {
    const best = sorted[0];
    if (typeof best.estimatedSavings !== 'number') {
      return `I can't fairly name a highest-savings deal because the sources don't provide comparable dollar estimates. ${best.businessName} is one option, but check its offer details and source before deciding.`;
    }
    return `Based on the savings estimates shown in this report, ${best.businessName} has the largest stated estimate at ${money(best.estimatedSavings)}. The estimate is ${best.savingsConfidence} confidence, so treat it as an estimate, not a guaranteed saving. Check the offer conditions before buying.`;
  }
  if (/compare|difference|versus|\bvs\b|which.*(cheaper|better)/.test(q)) {
    return sorted.slice(0, 3).map((deal, i) =>
      `${i + 1}. ${deal.businessName}: estimated savings ${money(deal.estimatedSavings)}; ${deal.savingsConfidence} confidence. ${deal.offerDetails?.length ? `Conditions: ${deal.offerDetails.join('; ')}` : 'No detailed restrictions were listed in the source.'}`
    ).join('\n');
  }
  if (/restriction|condition|expire|expiration|eligible|fine print|code|how.*(use|redeem)|redeem/.test(q)) {
    const matching = deals.filter(d => {
      const haystack = [d.businessName, d.description, ...(d.offerDetails ?? []), ...d.steps, d.expirationDate ?? ''].join(' ').toLowerCase();
      const terms = q.split(/\W+/).filter(word => word.length > 3 && !['what', 'about', 'there', 'their', 'does', 'have', 'from', 'with', 'this', 'that'].includes(word));
      return terms.some(word => haystack.includes(word));
    });
    const chosen = matching.length ? matching : deals.slice(0, 3);
    return chosen.slice(0, 3).map(d =>
      `${d.businessName}: ${d.offerDetails?.length ? d.offerDetails.join('; ') : 'The source did not provide detailed restrictions.'} ${d.expirationDate ? `Listed expiration: ${d.expirationDate}.` : ''} Steps: ${d.steps.length ? d.steps.join('; ') : 'Check the offer page for redemption steps.'}`
    ).join('\n');
  }
  if (/local|nearby|distance|miles|close/.test(q)) {
    const local = deals.filter(d => d.isLocal);
    return local.length
      ? local.slice(0, 4).map(d => `${d.businessName}: ${d.distance || 'distance not verified'}.`).join('\n')
      : "This report does not contain a verified local listing or distance. I won't guess how far away a deal is.";
  }
  return `I found ${deals.length} offers for ${result.query}. ${result.summary} You can ask me which offer has the largest stated savings, compare the leading offers, or review their restrictions. I only use information included in this deal report.`;
}

export function DealConversation({ result }: Props) {
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<Array<{ question: string; answer: string }>>([]);
  const [listening, setListening] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState('');
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const transcriptRef = useRef('');

  useEffect(() => () => {
    recognitionRef.current?.stop();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  useEffect(() => {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    transcriptRef.current = '';
    setListening(false);
    setQuestion('');
    setMessages([]);
    setVoiceMessage('');
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }, [result]);

  const speak = (answer: string) => {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(answer.replace(/\n/g, '. '));
    utterance.rate = 0.96;
    utterance.pitch = 1;
    window.speechSynthesis.speak(utterance);
  };

  const ask = (value = question, readAloud = false) => {
    const clean = value.trim();
    if (!clean) return;
    const answer = answerQuestion(clean, result);
    setMessages(current => [...current, { question: clean, answer }]);
    setQuestion('');
    if (readAloud) speak(answer);
  };

  const startVoice = () => {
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
      if (spokenQuestion) ask(spokenQuestion, true);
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
    <section className="max-w-3xl mx-auto mt-6 rounded-2xl border border-emerald-500/20 bg-slate-900/80 p-4 sm:p-5" aria-label="Ask Toby about these deals">
      <div className="flex items-center gap-2 mb-2">
        <MessageCircle className="w-5 h-5 text-emerald-300" />
        <h2 className="text-base font-bold text-white">Ask Toby about these deals</h2>
      </div>
      <p className="text-sm text-slate-400 mb-4">Ask about the best stated savings, compare offers, or check restrictions. Toby uses the details in this report and won't guess missing information.</p>
      <div className="flex flex-wrap gap-2 mb-4">
        {['Which deal looks best?', 'Compare the top offers', 'What are the restrictions?'].map(prompt => (
          <button key={prompt} type="button" onClick={() => ask(prompt)} className="rounded-full border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:border-emerald-400 hover:text-white">{prompt}</button>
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
      <form onSubmit={event => { event.preventDefault(); ask(); }} className="flex items-center gap-2">
        <input value={question} onChange={event => setQuestion(event.target.value)} placeholder="Ask a follow-up question…" aria-label="Ask Toby a question" className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none" />
        <button type="button" onClick={() => listening ? recognitionRef.current?.stop() : startVoice()} aria-label={listening ? "Stop listening" : "Ask by voice"} title={listening ? "Stop listening" : "Ask by voice"} className={`rounded-xl p-3 ${listening ? "bg-red-500 text-white" : "bg-slate-800 text-emerald-300"}`}>{listening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}</button>
        <button type="submit" disabled={!question.trim()} aria-label="Send question" className="rounded-xl bg-emerald-500 p-3 text-slate-950 disabled:opacity-40"><Send className="w-5 h-5" /></button>
      </form>
      {(listening || voiceMessage) && <p role="status" aria-live="polite" className="mt-2 text-xs text-emerald-300">{listening ? "Toby is listening… Tap the microphone again when you are finished." : voiceMessage}</p>}
    </section>
  );
}
