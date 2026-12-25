import { useEffect, useRef } from 'react';
import { getTurnstileSiteKey } from '@/utils/config';

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: {
        sitekey: string;
        theme?: 'light' | 'dark' | 'auto';
        callback: (token: string) => void;
        'expired-callback'?: () => void;
        'error-callback'?: () => void;
      }) => string;
      remove: (widgetId: string) => void;
    };
  }
}

interface Props { onVerify: (token: string) => void; }

export function TobyTurnstile({ onVerify }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const onVerifyRef = useRef(onVerify);
  onVerifyRef.current = onVerify;

  useEffect(() => {
    let cancelled = false;
    const renderWidget = () => {
      if (cancelled || !window.turnstile || !container.current || widgetId.current) return;
      widgetId.current = window.turnstile.render(container.current, {
        sitekey: getTurnstileSiteKey(),
        theme: 'dark',
        callback: token => onVerifyRef.current(token),
        'expired-callback': () => onVerifyRef.current(''),
        'error-callback': () => onVerifyRef.current(''),
      });
    };

    if (window.turnstile) renderWidget();
    else {
      let script = document.getElementById('cloudflare-turnstile-script') as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement('script');
        script.id = 'cloudflare-turnstile-script';
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
      }
      script.addEventListener('load', renderWidget, { once: true });
      if (!script.isConnected) document.head.appendChild(script);
      if (window.turnstile) renderWidget();
    }

    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) {
        window.turnstile.remove(widgetId.current);
        widgetId.current = null;
      }
    };
  }, []);

  return <div className="flex justify-center py-1"><div ref={container} /></div>;
}
