const { getDatabase } = require('@netlify/database');

async function withPaymentLedgerLock(sessionId, operation) {
  const client = await getDatabase().pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`payment-ledger:${sessionId}`]);
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { withPaymentLedgerLock };
