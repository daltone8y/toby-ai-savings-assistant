import { useEffect, useRef } from 'react';
import { getTurnstileSiteKey } from '@/utils/config';

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: {
        sitekey: string;
        theme?: 'light' | 'dark' | 'auto';
        size?: 'normal' | 'compact';
        callback: (token: string) => void;
        'expired-callback'?: () => void;
        'error-callback'?: () => void;
      }) => string;
      remove: (widgetId: string) => void;
    };
  }
}

interface Props {
  onVerify: (token: string) => void;
  onError: () => void;
  retryKey: number;
}

export function TobyTurnstile({ onVerify, onError, retryKey }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const onVerifyRef = useRef(onVerify);
  const onErrorRef = useRef(onError);
  onVerifyRef.current = onVerify;
  onErrorRef.current = onError;

  useEffect(() => {
    let cancelled = false;
    let script: HTMLScriptElement | null = null;
    let handleLoad: (() => void) | null = null;
    let handleError: (() => void) | null = null;
    let loadTimeout: number | null = null;

    const fail = () => {
      if (cancelled) return;
      onVerifyRef.current('');
      onErrorRef.current();
      if (script?.dataset.turnstileFailed !== 'true') {
        if (script) script.dataset.turnstileFailed = 'true';
        script?.remove();
      }
    };

    const renderWidget = () => {
      if (cancelled || !container.current || widgetId.current) return;
      if (!window.turnstile) {
        fail();
        return;
      }
      try {
        widgetId.current = window.turnstile.render(container.current, {
          sitekey: getTurnstileSiteKey(),
          theme: 'dark',
          size: 'compact',
          callback: token => onVerifyRef.current(token),
          'expired-callback': () => onVerifyRef.current(''),
          'error-callback': fail,
        });
      } catch {
        fail();
      }
    };

    if (window.turnstile) {
      renderWidget();
    } else {
      script = document.getElementById('cloudflare-turnstile-script') as HTMLScriptElement | null;
      if (script?.dataset.turnstileFailed === 'true') {
        script.remove();
        script = null;
      }
      if (!script) {
        script = document.createElement('script');
        script.id = 'cloudflare-turnstile-script';
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
      }

      handleLoad = () => {
        if (loadTimeout !== null) window.clearTimeout(loadTimeout);
        if (cancelled) return;
        renderWidget();
      };
      handleError = () => {
        if (loadTimeout !== null) window.clearTimeout(loadTimeout);
        fail();
      };
      script.addEventListener('load', handleLoad, { once: true });
      script.addEventListener('error', handleError, { once: true });
      if (!script.isConnected) document.head.appendChild(script);
      loadTimeout = window.setTimeout(fail, 15000);
      if (window.turnstile) {
        window.clearTimeout(loadTimeout);
        loadTimeout = null;
        renderWidget();
      }
    }

    return () => {
      cancelled = true;
      if (loadTimeout !== null) window.clearTimeout(loadTimeout);
      if (script && handleLoad) script.removeEventListener('load', handleLoad);
      if (script && handleError) script.removeEventListener('error', handleError);
      if (widgetId.current && window.turnstile) {
        window.turnstile.remove(widgetId.current);
        widgetId.current = null;
      }
    };
  }, [retryKey]);

  return <div className="flex max-w-full justify-center overflow-hidden py-1"><div ref={container} /></div>;
}
