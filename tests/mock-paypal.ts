import http from 'http';
import crypto from 'crypto';

/**
 * Local stand-in for the parts of the PayPal REST API this store calls. It is only reachable
 * when NODE_ENV=test and lives outside the application code, so production cannot load it.
 */
export interface MockOrder {
  id: string;
  number: string;
  value: string;
  currency: string;
  captureId: string | null;
  captureStatus: string;
}

export async function startMockPayPal(listenPort = 0) {
  const orders = new Map<string, MockOrder>();
  const byRequestId = new Map<string, string>();
  const state = {
    decline: false,
    loseCaptureResponse: false,
    captureAmount: null as string | null,
    verifySignature: true,
    captureCalls: 0,
    lastVerificationBody: '',
  };

  const orderJson = (o: MockOrder) => ({
    id: o.id,
    status: o.captureId ? 'COMPLETED' : 'CREATED',
    purchase_units: [
      {
        reference_id: o.number,
        custom_id: o.number,
        payee: { merchant_id: 'MOCKMERCHANT' },
        payments: o.captureId
          ? { captures: [{ id: o.captureId, status: o.captureStatus, custom_id: o.number, create_time: new Date().toISOString(), amount: { currency_code: o.currency, value: o.value } }] }
          : {},
      },
    ],
  });

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const url = req.url || '';
      if (url === '/v1/oauth2/token') return send(200, { access_token: 'mock-token', expires_in: 3600 });
      if (req.headers.authorization !== 'Bearer mock-token') return send(401, { name: 'AUTHENTICATION_FAILURE' });
      if (url === '/v1/notifications/verify-webhook-signature') {
        state.lastVerificationBody = body;
        const sig = (JSON.parse(body) as { transmission_sig: string }).transmission_sig;
        return send(200, { verification_status: state.verifySignature && sig === 'valid' ? 'SUCCESS' : 'FAILURE' });
      }
      if (url === '/v2/checkout/orders' && req.method === 'POST') {
        const requestId = String(req.headers['paypal-request-id'] || '');
        const known = byRequestId.get(requestId);
        if (known) return send(200, orderJson(orders.get(known)!));
        const unit = (JSON.parse(body) as { purchase_units: Array<{ custom_id: string; amount: { value: string; currency_code: string } }> }).purchase_units[0];
        const id = `MOCK${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
        orders.set(id, { id, number: unit.custom_id, value: unit.amount.value, currency: unit.amount.currency_code, captureId: null, captureStatus: 'COMPLETED' });
        byRequestId.set(requestId, id);
        return send(201, orderJson(orders.get(id)!));
      }
      const capture = url.match(/^\/v2\/checkout\/orders\/([^/]+)\/capture$/);
      if (capture) {
        state.captureCalls += 1;
        const order = orders.get(capture[1]);
        if (!order) return send(404, { name: 'RESOURCE_NOT_FOUND' });
        if (state.decline) return send(422, { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'INSTRUMENT_DECLINED' }] });
        if (order.captureId) return send(422, { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] });
        order.captureId = `CAP${crypto.randomBytes(7).toString('hex').toUpperCase()}`;
        if (state.captureAmount) order.value = state.captureAmount;
        if (state.loseCaptureResponse) return send(500, { name: 'INTERNAL_SERVER_ERROR' });
        return send(201, orderJson(order));
      }
      const get = url.match(/^\/v2\/checkout\/orders\/([^/]+)$/);
      if (get) {
        const order = orders.get(get[1]);
        return order ? send(200, orderJson(order)) : send(404, { name: 'RESOURCE_NOT_FOUND' });
      }
      const cap = url.match(/^\/v2\/payments\/captures\/([^/]+)$/);
      if (cap) {
        const order = [...orders.values()].find((o) => o.captureId === cap[1]);
        return order
          ? send(200, { id: cap[1], status: order.captureStatus, custom_id: order.number, create_time: new Date().toISOString(), amount: { currency_code: order.currency, value: order.value } })
          : send(404, { name: 'RESOURCE_NOT_FOUND' });
      }
      send(404, { name: 'NOT_FOUND' });
    });
  });
  await new Promise<void>((resolve) => server.listen(listenPort, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    orders,
    addHostedPayment(captureId: string, value: string) {
      orders.set(captureId, { id: captureId, number: '', value, currency: 'USD', captureId, captureStatus: 'COMPLETED' });
    },
    close: () => server.close(),
  };
}
