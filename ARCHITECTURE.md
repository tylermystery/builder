# Application Architecture Overview
This document outlines the technical architecture of the interactive event catalog.

## Published Store Catalog

`/api/public-catalog` manages the public community layer on the live site. Other hosted releases and previews read its guest `view=published` feed through their own function. This feed keeps the same public item and approved version IDs, omits community-only records and private review details, and does not forward visitor credentials. Live catalog mutations require the live hostname and the existing store permissions. Local Netlify Dev can still test mutations against its local database. Releases built before this routing was added need an update to use the shared feed.

**Which version is shown.** An idea is copied into the community layer when it is first added to a plan, before it is edited. Publishing it (`/publish`) compares the item the publisher sends with that copy and saves any difference as its newest approved, current version, so the catalog shows what the publisher saw. A listing already in the catalog is changed only through versions. When copies of a listing meet (a release's database, the shared record in Blobs), the one a publisher decided on last wins (`publisherStamp` in `netlify/functions/utils/shared-catalog-core.mjs`). In the browser, a plan's own copy of a published idea shows the published version; the plan's copy is kept in `_planCopyFields`, still saved with the plan, and offered to publishers under Versions.

**Maturity.** Store catalog items count as 100% until someone sets a value; ideas start from their AI estimate (`utils/itemMaturity.mjs`). In Edit Item, reaching 90% ticks "Add to the store catalog" for publishers. Visitors see only an "Idea" label.

## Brand Domains

A brand can have its own website domain on this project; its shop is the WTFun app itself, served at `/shop` and `/item/*` on the brand's domain with the brand's header above it (`shopPage` in `tools/build-brand-sites.mjs`), using the same stores, plans and payments. `netlify/functions/utils/brands.js` lists the brands. `tools/build-brand-sites.mjs` (run by `build.js`) turns each brand's content in `tools/brand-sites/` into pages under `brands/<slug>/` and adds rules to `_redirects` that match only that brand's domain. `netlify/functions/brand-inquiry.mjs` emails each contact form submission to the visitor and the store's contact email (`ContactEmail`) together. `utils/appRoot.js` tells the app where it lives and which store the domain opens; use `appRoot()` instead of `/` when building app links. On a brand domain a plan is created on first use, not on arrival, so code there must allow for `state.session.id` being null. The brand header names the shop with the store's "Shop Type Label" (`[data-shop-label]`, `utils/brandBar.js`, `netlify/functions/brand-label.mjs`), and the app's own logo and title are hidden unless a partner store is open (`data-partner-store`). `utils/currentPlan.js` remembers the visitor's plan there so returning to the shop reopens it; anything that starts a blank plan on purpose must call `forgetCurrentPlan()` first. A new brand domain also goes in `LIVE_ORIGINS` in `utils/catalogOrigin.mjs`. Deploy a brand before attaching its domain. Turn on `sender.verified` only once SendGrid has authenticated the brand's domain.

## Linked Plans

Plans are stored in Airtable, which every release shares. Links between them are in `plan_package_links`, and releases and previews can each run on their own copy of the database. `netlify/functions/utils/shared-package-links.mjs` keeps a site-wide record of links and removals in Netlify Blobs and brings the current database in step before links are read and after they are added. Like other plan edits, linking or unlinking in a preview therefore changes the real plan. Code that reads or writes `plan_package_links` in a new place should call `sync` first, and `remove` before deleting a link.

**Credit.** A plan's balance goes below zero when more was paid than it costs, and is shown as "$50.00 credit" (`balanceText` in `utils/planPackageTotals.mjs`). Linked balances are added up with their sign, so credit lowers the total of every plan above it.

**Status and paying together.** A link has a status (`status`, and `counts` for whether it is in the total); ideas don't count, and Done or Archived keep what they had. `utils/linkedPlanBilling.mjs` holds the money rules. Confirmed linked plans of the same store, including those inside them, are paid with the plan, once each. Published packages and other stores' plans are shown but paid separately. A plan whose price isn't known blocks checkout until it is fixed or made an idea.

- **Checkout:** only a plan with such links uses `/api/linked-checkout`; every other plan still uses `/api/create-payment-intent`. The server works out the amount and the split again before each change to the Stripe payment, and answers 409 with new amounts, charging nothing, when a balance changed.
- **Split:** the plan's own items first, then linked plans in the order they were linked. Credit moves only when it is used. The split is kept in the Stripe payment's metadata (`planShares0`…), because releases can use separate databases.
- **Recording:** `card-payment-ledger.js` writes each plan's share to that plan's own `PaymentHistory`, linked plans first and the open plan last, with `paidTogether` naming the others. The payment ID keeps a repeat from adding it twice. Refunds go back to the same plans.
- **Outside checkout:** cash, Zelle and email payments are divided the same way (`divideReceived`) when they are recorded, unless the publisher keeps them on one plan. `divided-payments.js` saves the whole payment on the plan it was recorded on, then each linked plan’s part under the same `manualPaymentId`. `dividing` on the first entry lists linked plans that may not match yet; `settle` brings them in step and is safe to repeat. Edits and voids are made on that first entry only. Payments recorded before this, and edits to them, stay undivided unless asked.

## Guests, Shared Chats and Plan RSVPs

- **Roles:** the server decides (`readPlanRole` in `netlify/functions/utils/plan-guests.mjs`). A row in `plan_guests` makes someone a guest; anyone else on the plan is a collaborator, so people from before guests existed kept their access. Opening a plan's link and joining makes someone a guest. Collaborators are invited by email or promoted by an owner; an owner's own choice of role (`locked_at`) is not undone by an earlier invitation. A plan with no account on it yet is open to whoever has its link.
- **What guests do:** view, chat, comment, react and RSVP. `plan-write.mjs` refuses or strips everything else, and the page mirrors that with `utils/planRole.js` and `utils/planAccess.js` (`blockIfCannotEditPlan` before any change to items, details or tasks).
- **Who sees what:** chats and tasks are private to collaborators until shared. `plan_guest_shares` holds the first message of each shared chat, and each shared task; replies follow their first message. What a guest writes is shared from the start; collaborators’ pages read the sharing again when such a chat arrives (`lookUpGuestChats` in `utils/planRole.js`). Reads are filtered in `airtable-data.mjs`, and emails and texts skip guests for private content. Storewide community is separate and unchanged.
- **Who is listed:** the plan header and people list show hosts (owners and editors) and guests separately (`isGuestMember` in `utils/planRole.js`); a plan without guests has no labels. Guests get their own plan status, worked out from the items and the chats they can see, never tasks (`getPlanConversationStatuses`).
- **Realtime:** chat and task content goes to collaborators only, on `private-plan-team-<planId>`. The presence channel, which guests are on, carries only a signal to read again. Never send message or task content on the presence channel.
- **RSVPs:** an owner opens RSVPs on any plan (`plan_rsvp_settings`) without publishing it. Answers are in `plan_rsvps`, through `/api/plan-rsvp`. A plan published as an event uses the event's RSVPs instead, merged with earlier answers. `send-rsvp-confirmation.js` sends the email.

## Duplicating a Plan

`/api/duplicate-plan` (`netlify/functions/duplicate-plan.mjs`) copies a plan for an owner or editor, who owns the copy. `utils/plan-duplicate-data.mjs` lists the saved plan data that is copied; anything not listed (chats, payments, invitations, live streams) starts fresh, so new plan content that should be copied must be added there. Guests are recorded before anyone is added, because someone on a plan without a guest record counts as an editor. Each request carries an `operationId`, so retrying never makes a second copy.

The application is built on a modular architecture to ensure maintainability and scalability. Each JavaScript file has a distinct responsibility, separating concerns like data management, API communication, user interaction, and UI rendering.

## Core Modules
- **main.js:** The primary entry point for the public-facing application. Orchestrates initial setup, data fetching, event listeners, and the first UI render.
- **teammate.js:** The primary entry point for the internal teammate profile page. Fetches and renders performance data for a specific teammate.
- **events.js:** A centralized module that handles all user interactions, containing event listeners for clicks, form inputs, and other user-driven events.
- **filtering.js:** Contains the complete logic for filtering and sorting the catalog based on user selections.
- **api.js:** Manages all communication with external services like Airtable and Cloudinary.
- **state.js:** Acts as a centralized, in-memory database for the application's current state.
- **config.js:** A simple module for storing global constants and configuration values.
- **session.js:** A minimal module, formerly used for managing session history in `localStorage`. This functionality has been deprecated in favor of a database-driven approach.

## Startup
`index.html` sets `html.app-booting` before anything paints, so only the header and loading skeleton show. `finishBoot()` in `main.js` removes it once the deferred stylesheet has applied and the first view has rendered; a 30-second timer and the `main.js` error handler are fallbacks. When you add or remove a static import, update the `modulepreload` list in `index.html` (`tests/startup.test.mjs` reports any difference).

## UI Modules
- **ui.js:** The central "hub" for the user interface, importing and re-exporting functions from component modules. It also contains general-purpose UI functions.
- **components/card.js:** Responsible for creating and rendering all card-based elements.
- **components/modal.js:** Manages the functionality of the detail and checkout modals.
- **components/itemWindow.js:** The item window's footer (total, price breakdown, quantity, main action, "…" menu), one-line rows and key facts; `modal.js` decides what each item type needs. Styles are in `css/item-window.css`, which stacks or splits the window by the space it has. `utils/priceBreakdown.mjs` explains a price line by line and must agree with `getRecordPrice` (tested).
- **components/presentation.js:** The presentation/plan view module. Renders items as a responsive CSS Grid of compact card tiles. Each card shows a hero photo with floating status badge (top-left), summary emoji (top-right), and lifecycle state badge (bottom-right for goal/locked/archived/completed). The card body displays the item name with an entry source-type badge (AI/solution/manual), merged-entry provenance as color-coded source pills, variation pills with lifecycle-aware styling, and a bottom meta bar. The meta bar contains a compact reaction bar showing the top 3 emojis as styled pill badges with counts, a task status badge (GTG/Check/Needs Attention/No Action) as a color-coded pill, and a comment count badge. Option group cards aggregate member lifecycle states via status chips, and also surface aggregate comment counts, combined reaction bars, and task status summaries across all group members. Clicking any card opens the detail modal directly. Drag-and-drop is powered by SortableJS with compact cards as direct draggable elements in grid mode. Cards can be reordered by dragging within the grid, with custom order persisted to session state. A radial menu appears on horizontal swipe or long-press, positioning itself around the card center with action buckets for lifecycle changes, reactions, comments, and deletion. Card-to-card merge detection uses dwell-time tracking — hovering a dragged card over another for 250ms activates merge mode with zone-aware visual feedback: dragging over the photo area triggers a hybrid merge (purple highlight), while the body area triggers an options merge (green highlight). The board features an enhanced empty state with category icons and a single-item nudge, staggered card entrance animations, ARIA accessibility (roles, labels, keyboard navigation), responsive touch targets, GPU-accelerated transforms with automatic cleanup, and support for prefers-reduced-motion and forced-colors media queries.
- **components/sidebar.js:** Controls the right-hand "Event Plan" panel and the "Favorites" carousel.
- **components/backgroundEngine.js:** The central engine that manages the animated WebGL canvas background and its reactive "energy" state.
- **components/effects/fluid.js:** The WebGL shader plugin that renders the "Fluid Energy" vortex.
- **components/liveStream.js:** (v3.8) Agora WebRTC live stream integration module. Handles SDK lazy-loading, client lifecycle (join/leave/publish/subscribe), local audio/video track management, remote user tracking, and stream state synchronization. Provides a callback-based API for the presentation layer to respond to stream events.

## Serverless Functions (`netlify/functions/`)
- **/api/process-email:** Receives email data from a webhook, uses the Gemini AI API to parse for sales information, and creates or updates records in the Airtable CRM.
- **/api/auth-start & /api/auth-verify:** Handle the passwordless "magic link" authentication flow.
- **/api/update-user-prefs:** Updates an authenticated user's record in Airtable with their notification preferences, such as phone number.
- **/api/send-notification:** Triggered when a new chat message is posted. It fetches collaborators for the session and sends real-time SMS alerts via Twilio to users who have opted in.
- **/api/agora-token:** (v3.8) Generates temporary Agora RTC tokens using the official `agora-token` AccessToken2 format. Validates that stream hosts are authenticated; viewers receive audience-role tokens. Returns test-mode responses when Agora credentials are not yet configured.
- **CRM email subsystem:** Store-scoped Netlify Database tables and modern Netlify Functions now manage Google mailbox OAuth, encrypted tokens, 24-month Inbox/Sent backfill, ten-minute Gmail history synchronization, two-way contact qualification, private plan interaction timelines, consent and suppression records, campaign audience snapshots, background SendGrid delivery, one-click unsubscribe, and signed SendGrid event processing. The first enrollment is Tyler's Mystery Tours, while every data path remains scoped by Airtable store ID for later publisher and multi-store access. Deployment configuration is documented in `CRM_SETUP.md`.
- **/api/email-payments (payments from email):** Lets a store's publishers connect a Gmail inbox and match the payments found there to plans. `utils/payment-email-parser.mjs` holds the supported senders and how each email is read; add a service there. `utils/payment-email-matching.mjs` only suggests plans. A publisher's confirmation writes a manual payment under the shared payment lock, marked with `emailPaymentId` so a retry never adds it twice. Only payment details are stored, not email text. `email-payments-schedule.ts` checks every 30 minutes. It shares the CRM's Google credentials (`GOOGLE_CRM_CLIENT_ID`, `GOOGLE_CRM_CLIENT_SECRET`, `CRM_TOKEN_ENCRYPTION_KEY`) but not its mailbox import, and needs `<site>/api/email-payments/google/callback` as an authorized redirect in Google. The Google app must be published "In production", because sign-ins to an app in "Testing" expire after 7 days.
- **Payments from email across releases:** `email_payments` and `payment_mailboxes` are kept in step with one private record per store in Netlify Blobs by `netlify/functions/utils/shared-email-payments.mjs`, because releases and previews can each run on their own database copy. The record wins over the database. Call `sync` before reading either table in a new place, and make every change through `change`; a direct update is undone by the next sync. Reviewing a payment, or connecting or disconnecting Gmail, in a preview therefore changes the real record.
- **Card and bank payments:** `utils/card-payment-ledger.js` is the only place the server records a Stripe payment, failure or refund on a plan. The checkout page (`/api/send-payment-receipt`) and the Stripe webhook both use it, so whichever arrives first counts the payment once; the browser saves a payment itself only if the server could not. In a saved payment `amount` is everything charged and `planAmount` is what counts towards the plan, without the fee, tip or chip-in. Always total payments with `creditedAmount`/`paymentTotal` from `utils/paymentHistory.mjs`, never by adding up `amount`. `feeEstimated` marks older payments whose fee was worked out afterwards from the charge. Refunds and failed bank payments are only noticed through the webhook, which needs `STRIPE_WEBHOOK_SECRET`.
- **Other Functions:** Proxies for Calendar, Cloudinary, Payments, and Chat services.

## Utility Modules
- **utils/debug.js:** Provides a simple, toggleable logging system for development.
- **utils/shader.js:** A minimal helper class to compile and run WebGL shader programs.
- **utils/debug-panel.js:** Visual debug panel for in-browser diagnostics.
- **/api/airtable-data:** The browser's only route to Airtable for reads, RSVPs and event publishing. The Airtable key exists only on the server. Allowed queries are listed in `netlify/functions/utils/airtable-query.mjs`; a new client query needs an entry there. Plan, task, message and permission changes go through `/api/plan-write`.
- **Light and dark:** `theme.js` runs in every page's `<head>`, sets `<html data-theme="dark">` from the visitor's choice (`siteTheme` in localStorage: auto, light or dark; auto follows the device) and fills any `<div data-theme-picker>` with the control. It fires `themechange` on `document`. Light styles are the source: `tools/dark-theme/generate.mjs` turns each page's CSS into `css/dark/<page>.css` at build time (run it by hand after changing styles; `tests/dark-theme.test.mjs` reports a stale copy). Do not edit those files; corrections go in `tools/dark-theme/extra/`. Colours in inline styles name their dark version with the original as fallback: `var(--dk-b-ffffff, #fff)` for backgrounds, `--dk-t-` for text, `--dk-l-` for lines. A store's palette has its own dark version (`resolveDarkPalette`). `partner.html` and `viewer.html` are always dark; emails, printing and receipts are always light. A new page needs the script tag and an entry in `PAGES`.
- **Store style:** Choices, presets and colour rules are in `utils/storeStyle.mjs`; `components/storeStyle.js` applies a store's saved look, `components/effects/storeEffects.js` draws the backgrounds, and `css/store-style.css` holds the page rules. Stylesheets use `var(--store-primary, <original colour>)`, so a store without a style keeps the original look. Panel, text and border colours use `--store-panel`, `--store-ink`, `--store-muted` and `--store-line` the same way; use these for new panels instead of plain white.
- **utils/airtableCache.js:** Caching layer for Airtable data to reduce API calls.
- **utils/planStateSync.js:** Plan state synchronization between client and Airtable, including plan-level reaction summary data (`planReactionEmoji`, `planReactionScore`, `planTotalReactions`, `planReactedItemCount`).
- **utils/realtimeUpdates.js:** Real-time update handling for collaborative features.
- **utils/imageOptimizer.js:** Cloudinary image optimization utilities.
- **utils/imageResizer.js:** Client-side image resizing.
- **utils/calendarExport.js:** Calendar export (iCal) functionality.

## Plan History

The History tab reads server-generated changes. New plans begin with their creation event; existing plans get a starting snapshot before their first journaled write. Older summaries remain visible but are not replay inputs. The timeline requires current plan access and either an existing collaborator relationship at the snapshot or an explicit role. Merely joining through a shared plan link does not grant access to prior private history.

An authorized `GET /api/plan-history?sessionId=<id>&view=replay` returns structured events in ascending sequence order. Page using `nextCursor` until it is empty; apply each record's `after` image by table and ID, or remove the record when `after` is null. Replay reconstructs recorded data without resending messages or invites. An `unverified` coverage value means Airtable's outcome could not be established. The journal does not cover direct Airtable edits, public catalog activity, payment webhooks, or all older integrations. Treat it as history for covered changes rather than a full backup.

## Vitality System (`vitality/`)
- **vitalityEngine.js:** Universal Vitality system core logic — four-realm scoring (cosmological, planetary, collective, internal) with synergy detection.
- **vitalityUI.js:** Vitality UI components for rendering scores and flow lines.
- **vitalityProfiles.js:** Vitality profile configuration.

## Emoji Reaction System (v3.7)
The reaction system uses a multi-emoji democratic model where each user can select multiple emojis per item, stored as `Map<userId, Set<emoji>>`. Reaction summaries are computed hierarchically:

- **Item Level:** Aggregates direct reactions + variation/option reactions (via compound keys) + linked comment thread reactions.
- **Thread Level:** Aggregates parent message reactions + all reply reactions.
- **Group Level:** Merges all member item reactions into a single democratic average.
- **Plan Level:** Aggregates hierarchical per-item reactions across the entire plan.

Key functions: `computeDemocraticAverage()` (config.js), `convertMessageReactions()` (config.js), `getItemSummaryEmoji()` (presentation.js), `getThreadSummaryEmoji()` (forumPanel.js), `getComponentMessageReactions()` (forumPanel.js), `broadcastReactionUpdate()` (presentation.js).

Debug diagnostics are available via `[REACTIONS-DEBUG]` and `[SUMMARY-DEBUG]` console log prefixes.

## Sharing, Brands and Inquiry Sources

- **Whose name an item carries:** `utils/shareBrand.mjs` decides, for share previews (`seo-prerender.ts`), the app's own page metadata (`components/modal.js`) and the sitemaps. An item sold only by a brand, or shared with other shops but in the "Activities" category, uses the brand's name and web address; everything else stays WTFun's. Its brand list must match `netlify/functions/utils/brands.js` (tested).
- **Sitemaps:** a brand's items are listed at `/sitemap-activities.xml` on its own domain and left out of WTFun's `/sitemap.xml`.
- **Inquiry sources:** `tools/brand-sites/visit-source.mjs` keeps how a visitor arrived in their browser for 90 days and sends it with the contact form as `source`, `campaign` and `first_page`. Links can name themselves with `?utm_source=instagram&utm_campaign=fort-battle`.

## Quotes & Questions from Email

- **What it is:** a store dashboard section (`components/emailInsights.js`) that searches a connected Gmail inbox for client praise and common questions. Publishers approve, shorten or reject each one. Approved quotes show in the item window; approved answers aren't shown anywhere yet.
- **Mailboxes** are shared with Payments from Email (`payment_mailboxes`, same Google return address). `find_payments = false` marks one connected only for quotes, so it is never searched for payments.
- **Searching:** `email-insights-worker.ts` (background) runs `utils/email-insights-scan.mjs`. The scan's database row keeps its place and a lease, so a search continues across runs, and conversations already read (same Gmail `historyId`) are skipped when searching again or further back.
- **Trust rules:** a quote is saved only if the client's own message contains those exact words, and edits may only cut words (`utils/email-insights-text.mjs`). Whole emails are never stored. Rejected quotes and the client's details are erased after 7 days, keeping a fingerprint so they aren't suggested again.
- **Pace and retries:** `utils/gmail-pace.mjs` keeps reading under Gmail's per-minute limit (a full conversation costs 120 of 6,000 units). A problem that may pass leaves the scan `running` with `last_error` set and its lease in the future; `email-insights-schedule.ts` restarts it. Only problems the publisher must fix, or ten failures in a row, pause it.
- **On the site:** `/api/client-quotes` (`utils/client-quotes.mjs`) serves approved quotes to `components/clientQuotes.js`, except where the client declined. `utils/quoteIdentity.mjs` decides what visitors see: the client's name and company are replaced and `public_label` describes them, unless `permission = 'granted'`, when `credit` names them. Always go through `publicQuote`; never send a row's `text`, `credit` or client fields to visitors directly.
- **Full-screen view:** `?full=1` on an item's address, or the button in the item window, shows it as a page (`components/fullView.js`, `css/full-view.css`). `syncFullView` in `modal.js` decides from the address, so it can be linked and shared; events, packages, groups and donations never use it. The booking card is the item window's own sidebar, so booking changes need no second copy. It shows the item's approved quotes and answers (also from `/api/client-quotes`), then fills up from the brand's storewide words in `utils/brandStory.mjs`, which is also the brand website's FAQ.
- **Item photos:** `fetchImagesForRecord` (`api.js`) shows files attached in Airtable ("Curated Images") first, then the Cloudinary files tagged for the item (`Media Tags`). Attachments add to the library and must never replace it. Cloudinary turns HEIC, MOV and GIF into formats every browser shows; `playableClip` (`utils/imageOptimizer.js`) gives the mp4. Attached videos are skipped, because Airtable can't convert them.

## AI Services

- **Private text** (client emails: the quote finder, CRM enrichment, `process-email.js`) goes through `askPrivately` in `netlify/functions/utils/private-ai.mjs`: Gemini first, OpenAI as the backup. It first confirms the Google key is on a paid plan, because Google may use free-tier content to improve its products. Never send client emails through `ai-provider.js`.
- **Everything else** (item, plan and image tools) uses `utils/ai-provider.js`, which works on either plan.
- Google retires models: a 404 in the logs means the model name at the top of these two files needs updating.
