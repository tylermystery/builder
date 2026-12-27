const busboy = require('busboy');

// SendGrid Inbound Parse sends "from" as a display string, e.g.
// `Jane Doe <jane@example.com>`, but reply_to.email must be a bare address.
function extractEmail(from) {
  const value = String(from || '').trim();
  const bracketed = value.match(/<([^<>]+)>\s*$/);
  const email = (bracketed ? bracketed[1] : value).trim();
  return /^[^\s@<>]+@[^\s@<>]+$/.test(email) ? email : '';
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  return new Promise((resolve) => {
    const fields = {};
    let bb;
    try {
      bb = busboy({ headers: event.headers });
    } catch (err) {
      // Missing or unsupported Content-Type
      resolve({ statusCode: 400, body: err.message });
      return;
    }

    bb.on('field', (name, val) => {
      fields[name] = val;
    });

    // Attachments are not forwarded, but must be drained for parsing to finish.
    bb.on('file', (name, stream) => {
      stream.on('error', () => {}); // reported by the parser's own error event
      stream.resume();
    });

    bb.on('error', (err) => {
      resolve({ statusCode: 400, body: err.message });
    });

    bb.on('finish', async () => {
      try {
        const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            personalizations: [{ to: [{ email: process.env.FORWARD_TO_GMAIL }] }],
            from: { email: 'forwarder@whatthefun.wtf', name: 'WhatTheFun Forwarder' },
            reply_to: { email: extractEmail(fields.from) || 'noreply@whatthefun.wtf' },
            subject: `[WTF Mail] ${fields.subject || '(No Subject)'}`,
            content: [
              {
                type: fields.html ? 'text/html' : 'text/plain',
                value: fields.html || fields.text || '(Empty message body)',
              },
            ],
          }),
        });

        if (!response.ok) {
          console.error('[forward-email] SendGrid rejected the message:', response.status, await response.text());
        }

        resolve({ statusCode: response.ok ? 200 : 500, body: 'Processed' });
      } catch (err) {
        console.error('[forward-email] Failed to forward message:', err.message);
        resolve({ statusCode: 500, body: err.message });
      }
    });

    const bodyBuffer = event.isBase64Encoded
      ? Buffer.from(event.body || '', 'base64')
      : Buffer.from(event.body || '');
    bb.end(bodyBuffer);
  });
};
