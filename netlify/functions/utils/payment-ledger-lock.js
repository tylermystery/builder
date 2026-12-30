const { getDatabase } = require('@netlify/database');
const { lockLedger } = require('./lock-ledger');

const withPaymentLedgerLock = async (sessionId, operation) => lockLedger(getDatabase().pool, sessionId, operation);

module.exports = { withPaymentLedgerLock };
