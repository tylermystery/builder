# Answering chats by email: setup

People can answer a chat email, or the daily digest, from their inbox. Until the steps below are done, emails go out exactly as before, without a reply address.

1. **Key.** In Netlify, set `EMAIL_REPLY_KEY` to a long random string of letters and digits (secret; all deploy contexts that send email). Publish again so functions get it.
2. **DNS** for `whatthefun.wtf`, at the provider that runs its name servers: add an `MX` record with host `reply`, value `mx.sendgrid.net`, priority `10`. Leave the existing `MX` record of `whatthefun.wtf` alone; it delivers `info@`.
3. **SendGrid** → Settings → Inbound Parse → Add Host & URL:
   - Subdomain `reply`, domain `whatthefun.wtf` (it has to be an authenticated domain)
   - Destination URL `https://whatthefun.wtf/api/email-replies?key=` followed by the key from step 1
   - Leave "POST the raw, full MIME message" off
4. **Turn it on.** Send any email to `test@reply.whatthefun.wtf`. When it arrives, `/api/email-replies` notes that mail gets through, and from then on chat emails carry a reply address. The function's log says `email-replies: unknown-address` for this test.

To stop, remove `EMAIL_REPLY_KEY` and publish. Changing the key means changing the URL in SendGrid too. Changing `JWT_SECRET` makes every reply address already sent stop working.

SendGrid can also sign its requests, but only through its API; the key in the URL does the same job here.
