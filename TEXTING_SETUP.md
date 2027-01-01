# Chats by text: setup

People sign up at `/text-updates.html`. Codes to confirm a number work as soon as this is published. Texts about chats start by themselves once steps 1 and 2 are done: the app asks Twilio every 10 minutes at most. Until then, everyone keeps getting email.

It uses `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_PHONE_NUMBER`. The Verify service that sends codes ("WTFun") is made the first time someone asks for one.

1. **Campaign.** In Twilio, A2P 10DLC → Campaigns → edit and resubmit. Carriers block texts from US numbers without an approved campaign. Use the wording below.
2. **Sender.** In Messaging → Services, open the campaign's messaging service and add our phone number to its Sender Pool.
3. **Answers.** On the phone number, under Messaging, set "A message comes in" to Webhook, `https://whatthefun.wtf/api/text-replies`, HTTP POST. The messaging service must be set to defer to the sender's webhook. `SITE_URL` has to match that address, because Twilio's signature covers it.

Leave Twilio's default STOP, START and HELP handling on. It answers those itself; the app only notes them.

## Campaign wording

**Description:** WTFun is an event planning website where groups plan events together. We text signed-up users when someone posts a new chat message or reply in a plan they belong to. Users can reply by text to answer in that chat. Messages are transactional; we send no marketing.

**How people opt in (message flow):** Users opt in on our public web page https://whatthefun.wtf/text-updates.html, which can be viewed without signing in. It is linked from "Get chats by text" in the account menu. The user signs in to their WTFun account, enters their mobile number, and ticks a consent checkbox that is unticked by default and reads: "I agree to receive text messages from WTFun about chats in my plans: new messages and replies, sent as they happen. Message frequency varies. Message and data rates may apply. Reply STOP to stop or HELP for help." The user then presses "Text me a code" and enters the 6-digit code to confirm the number is theirs. No texts about chats are sent without both steps. Consent is optional, is not needed to use WTFun, and covers text messages only. The page links to our Terms (https://whatthefun.wtf/terms-of-service.html) and Privacy Policy (https://whatthefun.wtf/privacy-policy.html). Mobile numbers and consent are not shared with third parties for marketing.

**Opt-in message:** WTFun: You will now get texts about chats in your plans. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to stop.

**Samples:**
1. WTFun: You will now get texts about chats in your plans. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to stop.
2. WTFun [1] Beach weekend / Sam: Does 6pm work for dinner? / Reply to answer. https://whatthefun.wtf/?session=recAbC123
3. WTFun [2] Team picnic / Alex: I booked the park for Saturday. / Reply "2: your answer"
4. Which chat is that for? Reply with just the number: [1] Beach weekend - Sam: Does 6pm work for dinner? [2] Team picnic - Alex: I booked the park for Saturday.

Contains links: yes. Contains phone numbers: no.
