# Chats by text: setup

People sign up at `/text-updates.html`. Codes to confirm a number work as soon as this is published. Texts about chats start by themselves once steps 1 and 2 are done: the app asks Twilio every 10 minutes at most. Until then, everyone keeps getting email.

It uses `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_PHONE_NUMBER`. The Verify service that sends codes ("WTFun") is made the first time someone asks for one. All three must come from the Twilio account that holds the UMW Community Collaborative campaign, and the number must be in that campaign's messaging service. After changing them, publish again. Email goes through SendGrid and doesn't use them.

1. **Campaign.** Twilio refused the first campaign because shops here offer alcohol-related services, and such a campaign can't be edited and resubmitted. Those listings and the text sign-up now ask for a date of birth, so register a **new** campaign with the wording below and mark it **age-gated**. Use the same messaging service; if Twilio doesn't offer it, delete the refused campaign first. Carriers block texts from US numbers without an approved campaign.
2. **Sender.** In Messaging → Services, open the campaign's messaging service and add our phone number to its Sender Pool.
3. **Answers.** On the phone number, under Messaging, set "A message comes in" to Webhook, `https://whatthefun.wtf/api/text-replies`, HTTP POST. The messaging service must be set to defer to the sender's webhook. `SITE_URL` has to match that address, because Twilio's signature covers it.

Texts contain links only if the approved campaign says they do ("embedded links: yes"). Otherwise the site leaves out its own, and shows "(link in the plan)" for links people write. After approval this is asked again every 6 hours.

Leave Twilio's default STOP, START and HELP handling on. It answers those itself; the app only notes them.

## Brand

WTFun is run by UMW Community Collaborative, so the brand is registered to it. It needs its own customer profile in Twilio: the approved one belongs to another company. Never write the EIN in this file, which is public.

| Field | Value |
|---|---|
| Legal business name | `UMW Community Collaborative`, exactly as on the IRS letter (CP 575 or 147C), including any ending such as "Inc." |
| Business type | Non-profit Corporation |
| Company type | Non-profit |
| Registration number | US EIN, from the same IRS letter |
| Industry | Not for profit |
| Regions | USA and Canada |
| Website | `https://whatthefun.wtf` |
| Address | As on the IRS letter |
| Authorized representative | An officer of the organization |
| Email | `info@whatthefun.wtf`. Free addresses such as Gmail are refused |
| Brand | Low-Volume Standard |

The campaign's use case is Low Volume Mixed.

## Campaign wording

Register only once the sign-up page, Terms and Privacy Policy that name UMW Community Collaborative are live, and once its brand is approved. Choose that brand, not the older one. Keep the samples in step with what `utils/phone-texts.mjs` and `text-replies.mjs` send.

**Description**

```
WTFun (https://whatthefun.wtf) is an event planning website run by UMW Community Collaborative, a 501(c)(7) non-profit also known as Union Machine Works. Groups use it to plan events together. This campaign sends automated account notifications to registered WTFun users who have signed up for texts. A text is sent when there is a new chat message or reply in an event plan the user belongs to, so they do not miss decisions about their event. Users who separately agree also get one reminder about an hour before a task assigned to them is due. Users can reply to a text to post their answer in that plan's chat. We also send a sign-up confirmation and short replies about an answer, such as asking which chat it is for. We send no marketing or promotional messages.

WTFun does not sell alcohol. A few of its listings are event services that involve alcohol, such as hiring a licensed bartender, provided with the required licenses and permits. These texts do not promote them. Those listings are hidden until the visitor enters a full date of birth showing they are 21 or older, and the same check is required to sign up for texts.
```

**How people opt in (message flow)**

```
Users opt in on our public web page https://whatthefun.wtf/text-updates.html, which can be viewed without signing in. The page states that WTFun is run by UMW Community Collaborative (also known as Union Machine Works), which sends these texts. The page is the only way to opt in and is linked from "Get chats by text", under Notifications in the account menu on https://whatthefun.wtf.

Steps: 1) The user signs in to their WTFun account and opens the page. 2) They enter their mobile number. 3) They enter their full date of birth (month, day and year). Anyone under 21 is refused and cannot sign up. 4) They tick a consent checkbox, unticked by default, that reads: "I agree to receive text messages from WTFun about chats in my plans: new messages and replies, sent as they happen. Message frequency varies. Message and data rates may apply. Reply STOP to stop or HELP for help." 5) They press "Text me a code" and enter the 6-digit code to confirm the number is theirs. 6) They receive a confirmation text with help and opt-out instructions. No chat texts are sent unless the person is 21 or older, the box is ticked and the number is confirmed.

Reminders of tasks need a second, separate consent. After completing the steps above, a signed-in user can open their notification settings on https://whatthefun.wtf and, under "Your tasks", tick a checkbox, unticked by default, that reads: "I agree to also receive text messages from WTFun reminding me before tasks given to me are due. Message frequency varies. Message and data rates may apply. Reply STOP to stop or HELP for help." Without it, reminders go by email. They can untick it at any time.

Consent is optional, is not required to use WTFun, and covers text messages only. The page links to our Terms (https://whatthefun.wtf/terms-of-service.html) and Privacy Policy (https://whatthefun.wtf/privacy-policy.html). Mobile numbers and consent are not shared with third parties for marketing. Users can turn texts off on the same page or by replying STOP.
```

**Privacy policy:** https://whatthefun.wtf/privacy-policy.html

**Terms:** https://whatthefun.wtf/terms-of-service.html

**Opt-in message**

```
WTFun: You will now get texts about chats in your plans. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to stop.
```

**Opt-in keywords:** none. People can't join by text.

**Sample 1**

```
WTFun: You will now get texts about chats in your plans. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to stop.
```

**Sample 2**

```
WTFun [1] Beach weekend
Sam: Does 6pm work for dinner?
Reply to answer. https://whatthefun.wtf/?session=recAbC123
```

**Sample 3**

```
WTFun [2] Team picnic
Alex: I booked the park for Saturday.
Reply "2: your answer" https://whatthefun.wtf/?session=recDeF456
```

**Sample 4**

```
WTFun: Which chat is that for? Reply with just the number:
[1] Beach weekend - Sam: Does 6pm work for dinner?
[2] Team picnic - Alex: I booked the park for Saturday.
```

**Sample 5**

```
WTFun reminder: "Pick up the ice" is due today at 3:30 PM (Pacific).
Plan: Beach weekend
This is only a reminder, so please don't answer it. https://whatthefun.wtf/?session=recAbC123&chat=tasks
```

Embedded links: yes. Phone numbers: no. Direct lending: no. Age-gated content: **yes**.
