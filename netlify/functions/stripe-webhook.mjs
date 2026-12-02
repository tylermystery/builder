import webhook from './utils/stripe-webhook.js';

export default function handler(request) {
  return webhook.handleStripeWebhook(request);
}
