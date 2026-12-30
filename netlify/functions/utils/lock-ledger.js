// One change at a time to a plan's payments. No packages are required here: a function written as an ES
// module couldn't load them once deployed, so those bring their own pool.
async function lockLedger(pool, sessionId, operation) {
  const client = await pool.connect();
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

module.exports = { lockLedger };
