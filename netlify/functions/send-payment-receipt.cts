export default function handler(request: Request): Promise<Response> {
  const receipts = require('./utils/send-payment-receipt.js');
  return receipts.handleSendPaymentReceipt(request);
}
