// The RSVP confirmation email, for published events (send-rsvp-confirmation.js) and for
// plans that collect their own RSVPs (plan-rsvp.mjs).
const sgMail = require('@sendgrid/mail');
const { buildFrom, fetchStoreName } = require('./email-config');

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Dates come as "2026-12-30" or with a time after it; only the day is wanted. */
const dateOnly = value => String(value || '').slice(0, 10);

/**
 * Format a date string for iCal (YYYYMMDDTHHMMSSZ)
 */
function formatICalDate(dateStr, timeStr = null) {
  const dateObj = new Date(dateOnly(dateStr) + 'T00:00:00');

  if (timeStr) {
    // Tolerates "7:00 PM", "11 am", "11am", and the first time in a range like "5 - 8 pm"
    const match = timeStr.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (match) {
      let hours = parseInt(match[1], 10);
      const minutes = match[2] ? parseInt(match[2], 10) : 0;
      const meridiem = match[3] ? match[3].toUpperCase() : null;
      if (meridiem === 'PM' && hours !== 12) hours += 12;
      else if (meridiem === 'AM' && hours === 12) hours = 0;
      dateObj.setHours(hours, minutes, 0, 0);
    }
  } else {
    dateObj.setHours(11, 0, 0, 0);
  }

  return dateObj;
}

/**
 * Append the shareable WTF link to a calendar entry's notes so invitees can
 * open the plan and RSVP from their calendar. No-op when there is no link.
 */
function withWtfLink(description, wtfLink) {
  const desc = description || '';
  if (!wtfLink) return desc;
  return desc ? `${desc}\n\nView & RSVP: ${wtfLink}` : `View & RSVP: ${wtfLink}`;
}

/**
 * Build Google Calendar URL
 */
function buildGoogleCalendarUrl(event) {
  const title = encodeURIComponent(event.name || 'Event');
  const description = encodeURIComponent(withWtfLink(event.description, event.wtfLink));
  const location = encodeURIComponent(event.location || '');

  const startDate = formatICalDate(event.date, event.time);
  const duration = event.time ? (event.duration || 2) : 8;
  const endDate = new Date(startDate);
  endDate.setHours(endDate.getHours() + duration);

  const fmt = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const h = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    const s = String(d.getSeconds()).padStart(2, '0');
    return `${y}${m}${day}T${h}${min}${s}`;
  };

  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${fmt(startDate)}/${fmt(endDate)}&details=${description}&location=${location}`;
}

/**
 * Build Outlook Calendar URL
 */
function buildOutlookCalendarUrl(event) {
  const title = encodeURIComponent(event.name || 'Event');
  const description = encodeURIComponent(withWtfLink(event.description, event.wtfLink));
  const location = encodeURIComponent(event.location || '');

  const startDate = formatICalDate(event.date, event.time);
  const duration = event.time ? (event.duration || 2) : 8;
  const endDate = new Date(startDate);
  endDate.setHours(endDate.getHours() + duration);

  return `https://outlook.live.com/calendar/0/deeplink/compose?subject=${title}&body=${description}&location=${location}&startdt=${startDate.toISOString()}&enddt=${endDate.toISOString()}&path=/calendar/action/compose&rru=addevent`;
}

/**
 * Build iCal (.ics) file content
 */
function buildICalContent(event) {
  const startDate = formatICalDate(event.date, event.time);
  const duration = event.time ? (event.duration || 2) : 8;
  const endDate = new Date(startDate);
  endDate.setHours(endDate.getHours() + duration);

  const esc = (t) => (t || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

  const fmtUtc = (d) => {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    const h = String(d.getUTCHours()).padStart(2, '0');
    const min = String(d.getUTCMinutes()).padStart(2, '0');
    const s = String(d.getUTCSeconds()).padStart(2, '0');
    return `${y}${m}${day}T${h}${min}${s}Z`;
  };

  // Floating local time (no Z): preserves the wall-clock time the host set so the
  // invitee sees the same time whatever timezone they import the file in. The
  // function runs in UTC, where the schedule's hours were set, so the UTC
  // components are exactly the intended wall-clock values.
  const fmtFloating = (d) => fmtUtc(d).slice(0, -1);

  // Fold content lines to 75 octets (RFC 5545) so the description/location — which
  // include the "View & RSVP" link and a full address — are not dropped on import.
  const fold = (line) => {
    if (line.length <= 75) return line;
    let out = line.slice(0, 75);
    let rest = line.slice(75);
    while (rest.length > 74) {
      out += `\r\n ${rest.slice(0, 74)}`;
      rest = rest.slice(74);
    }
    return `${out}\r\n ${rest}`;
  };

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//WTFun//Event Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${Date.now()}@whatthefun.com`,
    `DTSTAMP:${fmtUtc(new Date())}`,
    `DTSTART:${fmtFloating(startDate)}`,
    `DTEND:${fmtFloating(endDate)}`,
    `SUMMARY:${esc(event.name)}`,
    `DESCRIPTION:${esc(withWtfLink(event.description, event.wtfLink))}`,
    `LOCATION:${esc(event.location)}`,
    ...(event.wtfLink ? [`URL:${event.wtfLink}`] : []),
    'STATUS:CONFIRMED',
    'SEQUENCE:0',
    'END:VEVENT',
    'END:VCALENDAR'
  ].map(fold).join('\r\n');
}

/**
 * Format date for display in the email
 */
function formatDisplayDate(dateStr) {
  const d = new Date(dateOnly(dateStr) + 'T00:00:00');
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
}

/**
 * @param eventData { name, description, location, date, time, duration, wtfLink }
 */
function buildRsvpEmail({ eventData, rsvpType, userName }) {
  const rsvpLabel = rsvpType === 'yes' ? "You're Going!" : "You're a Maybe!";
  const rsvpSubLabel = rsvpType === 'yes'
    ? "We're excited to have you join us."
    : "We hope you can make it — we'd love to see you there.";

  // Build calendar links (only if event has a date)
  let calendarSection = '';
  if (eventData.date) {
    const googleUrl = buildGoogleCalendarUrl(eventData);
    const outlookUrl = buildOutlookCalendarUrl(eventData);

    calendarSection = `
      <div style="margin: 28px 0 0 0; padding: 24px; background: #f8f9fb; border-radius: 12px; text-align: center;">
        <div style="font-weight: 600; color: #333; font-size: 15px; margin-bottom: 14px;">Add to Your Calendar</div>
        <div style="display: inline-block;">
          <!--[if mso]>
          <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td style="padding: 0 6px;">
          <![endif]-->
          <a href="${googleUrl}" target="_blank" style="display: inline-block; padding: 10px 20px; background: #4285f4; color: white; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px; margin: 4px;">
            Google Calendar
          </a>
          <!--[if mso]>
          </td><td style="padding: 0 6px;">
          <![endif]-->
          <a href="${outlookUrl}" target="_blank" style="display: inline-block; padding: 10px 20px; background: #0078d4; color: white; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px; margin: 4px;">
            Outlook
          </a>
          <!--[if mso]>
          </td></tr></table>
          <![endif]-->
        </div>
        <div style="margin-top: 10px; font-size: 12px; color: #999;">No login required — just click to save the event.</div>
      </div>
    `;
  }

  // Build event details section
  const dateDisplay = eventData.date ? formatDisplayDate(eventData.date) : 'Date TBD';
  const timeDisplay = eventData.time || '';
  const locationDisplay = eventData.location || '';

  const eventDetailsRows = [];
  eventDetailsRows.push(`
    <tr>
      <td style="padding: 10px 0; border-bottom: 1px solid #f0f0f0;">
        <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: #999; margin-bottom: 4px;">When</div>
        <div style="font-size: 16px; color: #333; font-weight: 500;">${dateDisplay}${timeDisplay ? ` at ${escapeHtml(timeDisplay)}` : ''}</div>
      </td>
    </tr>
  `);

  if (locationDisplay) {
    eventDetailsRows.push(`
      <tr>
        <td style="padding: 10px 0; border-bottom: 1px solid #f0f0f0;">
          <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: #999; margin-bottom: 4px;">Where</div>
          <div style="font-size: 16px; color: #333; font-weight: 500;">${escapeHtml(locationDisplay)}</div>
        </td>
      </tr>
    `);
  }

  if (eventData.description) {
    const shortDesc = eventData.description.length > 200
      ? eventData.description.substring(0, 200) + '...'
      : eventData.description;
    eventDetailsRows.push(`
      <tr>
        <td style="padding: 10px 0;">
          <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: #999; margin-bottom: 4px;">About</div>
          <div style="font-size: 14px; color: #555; line-height: 1.5; white-space: pre-line;">${escapeHtml(shortDesc)}</div>
        </td>
      </tr>
    `);
  }

  // Build the official invite email HTML
  const emailHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin: 0; padding: 0; background-color: #f4f4f7; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #f4f4f7;">
        <tr>
          <td align="center" style="padding: 40px 20px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 24px rgba(0, 0, 0, 0.08);">

              <!-- Header Banner -->
              <tr>
                <td style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 40px 32px; text-align: center;">
                  <div style="font-size: 14px; text-transform: uppercase; letter-spacing: 3px; color: rgba(255,255,255,0.85); margin-bottom: 12px;">RSVP Confirmation</div>
                  <div style="font-size: 26px; font-weight: 700; color: white; line-height: 1.3;">${escapeHtml(eventData.name)}</div>
                </td>
              </tr>

              <!-- RSVP Status Badge -->
              <tr>
                <td style="padding: 0; text-align: center;">
                  <div style="display: inline-block; margin-top: -18px; padding: 10px 28px; background: ${rsvpType === 'yes' ? '#28a745' : '#ffc107'}; color: ${rsvpType === 'yes' ? 'white' : '#333'}; border-radius: 24px; font-weight: 700; font-size: 15px; letter-spacing: 0.5px;">
                    ${rsvpLabel}
                  </div>
                </td>
              </tr>

              <!-- Body Content -->
              <tr>
                <td style="padding: 28px 32px 8px;">
                  <p style="color: #555; font-size: 16px; line-height: 1.6; margin: 0 0 8px;">
                    Hi ${escapeHtml(userName)},
                  </p>
                  <p style="color: #555; font-size: 16px; line-height: 1.6; margin: 0;">
                    ${rsvpSubLabel}
                  </p>
                </td>
              </tr>

              <!-- Event Details Card -->
              <tr>
                <td style="padding: 16px 32px;">
                  <div style="background: #fafbfc; border: 1px solid #eee; border-radius: 12px; padding: 20px 24px;">
                    <div style="font-weight: 700; color: #333; font-size: 16px; margin-bottom: 12px; padding-bottom: 10px; border-bottom: 2px solid #667eea;">Event Details</div>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                      ${eventDetailsRows.join('')}
                    </table>
                  </div>
                </td>
              </tr>

              <!-- Calendar Buttons -->
              <tr>
                <td style="padding: 0 32px;">
                  ${calendarSection}
                </td>
              </tr>

              <!-- View Event Button -->
              <tr>
                <td style="padding: 24px 32px; text-align: center;">
                  <a href="${escapeHtml(eventData.wtfLink)}" style="display: inline-block; padding: 14px 36px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 16px;">
                    View Event Details
                  </a>
                </td>
              </tr>

              <!-- Footer -->
              <tr>
                <td style="padding: 20px 32px 28px; text-align: center; border-top: 1px solid #f0f0f0;">
                  <p style="color: #aaa; font-size: 12px; margin: 0; line-height: 1.5;">
                    This is a confirmation of your RSVP. You can update your response at any time.
                  </p>
                  <p style="color: #bbb; font-size: 11px; margin: 8px 0 0;">
                    Powered by WTFun
                  </p>
                </td>
              </tr>

            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `;

  const icalContent = eventData.date ? buildICalContent(eventData) : null;
  return {
    subject: `RSVP confirmed: ${eventData.name}`.replace(/[\r\n]+/g, ' '),
    text: [`Hi ${userName},`, `${rsvpLabel} ${rsvpSubLabel}`, eventData.name, `When: ${dateDisplay}${timeDisplay ? ` at ${timeDisplay}` : ''}`,
      locationDisplay && `Where: ${locationDisplay}`, `View details or change your answer: ${eventData.wtfLink}`].filter(Boolean).join('\n\n'),
    html: emailHtml,
    ...(icalContent ? { attachments: [{
      content: Buffer.from(icalContent).toString('base64'),
      filename: `${(eventData.name || 'event').replace(/[^a-z0-9]/gi, '_')}.ics`,
      type: 'text/calendar',
      disposition: 'attachment'
    }] } : {})
  };
}

async function sendRsvpEmail({ to, storeId, eventData, rsvpType, userName }) {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
  const from = buildFrom(await fetchStoreName(storeId));
  await sgMail.send({ to, from, ...buildRsvpEmail({ eventData, rsvpType, userName }) });
}

module.exports = { buildGoogleCalendarUrl, buildICalContent, buildOutlookCalendarUrl, buildRsvpEmail, escapeHtml, formatDisplayDate, sendRsvpEmail };
