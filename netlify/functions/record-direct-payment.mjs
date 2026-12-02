import payment from './utils/record-direct-payment.js';

export default function handler(request) {
  return payment.handleDirectPayment(request);
}
