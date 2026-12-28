import { memo, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';

interface PayPalNamespace {
  HostedButtons?: (config: { hostedButtonId: string }) => { render: (target: HTMLElement) => Promise<void> };
  Buttons?: (config: Record<string, unknown>) => { render: (target: HTMLElement) => Promise<void>; close?: () => Promise<void> };
}
declare global {
  interface Window {
    paypal?: PayPalNamespace;
  }
}

let loading: { key: string; promise: Promise<PayPalNamespace> } | null = null;

function loadSdk(clientId: string, ordersApi: boolean): Promise<PayPalNamespace> {
  const components = ordersApi ? 'buttons' : 'hosted-buttons';
  const key = `${clientId}:${components}`;
  if (loading?.key === key) return loading.promise;
  document.querySelector('script[data-dil0-paypal]')?.remove();
  delete window.paypal;
  const promise = new Promise<PayPalNamespace>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&components=${components}&disable-funding=venmo&currency=USD${ordersApi ? '&intent=capture' : ''}`;
    script.async = true;
    script.dataset.dil0Paypal = 'true';
    const nonce = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content;
    if (nonce) script.dataset.cspNonce = nonce;
    script.onload = () => (window.paypal ? resolve(window.paypal) : reject(new Error('unavailable')));
    script.onerror = () => reject(new Error('unavailable'));
    document.head.appendChild(script);
  }).catch((err) => {
    loading = null; // so "Try again" really tries again
    throw err;
  });
  loading = { key, promise };
  return promise;
}

interface Props {
  clientId: string;
  hostedButtonId: string;
  ordersApi: boolean;
  orderNumber: string;
  accessToken: string;
  onDone: () => void;
  onError: (message: string) => void;
}

/**
 * Renders PayPal's own buttons. The browser only starts the payment; the server creates the PayPal
 * order, captures it and decides whether the store order is paid.
 */
export const PayPalButtons = memo(function PayPalButtons({ clientId, hostedButtonId, ordersApi, orderNumber, accessToken, ...callbacks }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(callbacks);
  latest.current = callbacks;
  const [status, setStatus] = useState<'loading' | 'ready' | 'confirming' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    const target = document.createElement('div');
    box.current?.replaceChildren(target);
    setStatus('loading');
    const body = { orderNumber, accessToken };
    let message = '';

    loadSdk(clientId, ordersApi)
      .then(async (paypal) => {
        if (!alive) return;
        if (ordersApi && paypal.Buttons) {
          await paypal
            .Buttons({
              style: { layout: 'vertical', color: 'white', shape: 'rect', label: 'pay', height: 50 },
              createOrder: async () => {
                message = '';
                latest.current.onError('');
                try {
                  return (await api<{ paypalOrderId: string }>('/api/paypal/create-order', { body })).paypalOrderId;
                } catch (err) {
                  message = (err as Error).message;
                  throw err;
                }
              },
              onApprove: async (data: { orderID: string }, actions: { restart?: () => void }) => {
                setStatus('confirming');
                try {
                  await api('/api/paypal/capture-order', { body: { ...body, paypalOrderId: data.orderID } });
                  latest.current.onDone();
                } catch (err) {
                  if (alive) setStatus('ready');
                  if (err instanceof ApiError && err.code === 'instrument_declined' && actions.restart) return actions.restart();
                  if (err instanceof ApiError && (err.status >= 500 || err.status === 0)) {
                    // The money may have moved even though we got no answer. The order page checks with PayPal.
                    latest.current.onDone();
                    return;
                  }
                  latest.current.onError((err as Error).message);
                }
              },
              onCancel: () => latest.current.onError('You closed PayPal before paying. Nothing was charged, and your order is still open.'),
              onError: () => latest.current.onError(message || 'PayPal ran into a problem. Nothing was charged. Please try again.'),
            })
            .render(target);
        } else if (paypal.HostedButtons) {
          await paypal.HostedButtons({ hostedButtonId }).render(target);
        } else throw new Error('unavailable');
        if (alive) setStatus('ready');
      })
      .catch(() => alive && setStatus('failed'));
    return () => {
      alive = false;
      target.remove();
    };
  }, [clientId, hostedButtonId, ordersApi, orderNumber, accessToken, attempt]);

  return (
    <div>
      {status === 'loading' && <div className="skeleton h-[50px]" role="status"><span className="visually-hidden">Loading PayPal</span></div>}
      {status === 'confirming' && <p role="status" className="notice">Confirming your payment. Keep this page open.</p>}
      {status === 'failed' && (
        <div role="alert" className="notice notice-bad">
          <p>PayPal could not load. An ad blocker or a strict network is the usual reason. Nothing was charged.</p>
          <button type="button" className="btn btn-line btn-sm mt-3" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </div>
      )}
      {/* PayPal's frames are built for a light page. Inside a dark colour scheme browsers paint them a white backdrop. */}
      <div ref={box} style={{ colorScheme: 'light' }} className={`rounded-theme ${ordersApi ? '' : 'bg-white p-3'} ${status === 'ready' ? '' : 'hidden'}`} />
    </div>
  );
});
