import { randomUUID } from 'node:crypto';

export default async function handler(request: Request): Promise<Response> {
  const incomingId = request.headers.get('x-payment-request-id') || '';
  const requestId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(incomingId) ? incomingId : randomUUID();
  const method = ['GET', 'POST', 'PATCH', 'DELETE'].includes(request.method) ? request.method : 'OTHER';
  const start = Date.now();
  console.info('[record-direct-payment] Request started.', { requestId, method });
  let response;
  try {
    const payment = require('./utils/record-direct-payment.js');
    response = await payment.handleDirectPayment(request, requestId);
  } catch (error) {
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[A-Z0-9_]{1,30}$/.test(error.code)
      ? error.code : 'unknown';
    console.error('[record-direct-payment] Handler unavailable.', { requestId, method, code });
    response = Response.json({ error: 'The manual payments service could not start.' }, { status: 503 });
  }
  response.headers.set('x-payment-request-id', requestId);
  response.headers.set('cache-control', 'no-store');
  console.info('[record-direct-payment] Request finished.', { requestId, method, status: response.status, elapsedMs: Date.now() - start });
  return response;
}
