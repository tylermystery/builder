export default function handler(request: Request): Promise<Response> {
  const webhook = require('./utils/stripe-webhook.js');
  return webhook.handleStripeWebhook(request);
}
