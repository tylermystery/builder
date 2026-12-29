// Website content for www.tylersmysterytours.com, carried over from its Squarespace site.
// Built by tools/build-brand-sites.mjs; styles are in brands/tylers-mystery-tours/site.css.
import { fillVisitSource, visitSourceScript } from './visit-source.mjs';

const DIR = '/brands/tylers-mystery-tours';
const SHOP = 'shop'; // the WTFun app under this site's header (tools/build-brand-sites.mjs)
// The shop's name. `showShopLabel` and site.js replace it with the store dashboard's "Shop type label".
const BUILDER = '<span data-shop-label>Event Builder</span>';
const ADVENTURES = 'shop?session=recJCdfi0ppmwqOqM&amp;category=jack+london+adventures';
const WAREHOUSE = 'https://www.umwcommunity.com/';
const PHONE = '(415) 484-5202';
const TEL = 'tel:+14154845202';
const NAME = 'Tyler’s Mystery Tours';

const SOCIAL = [
    ['Yelp', 'https://www.yelp.com/biz/tylers-mystery-tours-san-francisco-2'],
    ['Instagram', 'https://www.instagram.com/tylersmysterytours/'],
    ['Facebook', 'https://www.facebook.com/tylersmysterytours'],
    ['LinkedIn', 'https://www.linkedin.com/company/tyler-s-mystery-tours/'],
];

const FAQ = [
    ['What separates you from other companies?', 'We specialize and take pride in our unique, engaging activities that bond a group like no other. Forget typical outdated team building and ice breakers — remember mystery trips and adventure!'],
    ['Will I, or anyone in my group, know the details of the event?', 'Yes, typically a liaison will help us customize an event for your group and know all the necessary details. We will work directly with your liaison to tailor your event to your group’s size, budget, energy level, competitiveness, age-range, etc.!'],
    ['What kind of activities are to be expected?', 'Activities that can take place on a TMT event are only as limited as our imaginations. We can arrange anything — from extreme sports to volunteering opportunities to relaxing getaways. Contact us for examples that would be perfect for your particular group!'],
    ['How much is this going to cost?', 'Trip costs range drastically depending on each aspect of your event, including in particular: activities, destinations, accommodations, and group size.'],
    ['What if we have dietary, physical, or religious restrictions?', 'All individual restrictions will be accommodated with a variety of options or alternatives as desired.'],
    ['Are your trips safe and do you have insurance?', 'Safety is of utmost importance to us at TMT. We pride ourselves on observing every safety precaution. We are a fully-insured limited liability company and will collect and retain limited liability releases for all participants.'],
];

const img = (name, alt, extra = 'loading="lazy"') => `<img src="${DIR}/assets/${name}.webp" alt="${alt}" ${extra}>`;
// Looping photos play for everyone, as on the original site, and can be paused.
const animated = (name, alt, extra = 'loading="lazy"') => `${img(name, alt, `${extra} data-still="${DIR}/assets/${name}-still.webp"`)}<button class="motion-toggle" type="button" aria-pressed="false" hidden>Pause</button>`;
const list = items => `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>`;
const contactButton = '<p class="center"><a class="button" href="contact">Contact Us to Schedule Your Event!</a></p>';

const activity = ({ photo, title, body }) => `
<div class="banner">${photo}</div>
<section class="navy"><div class="narrow"><h1 class="ruled">${title}</h1>${body}${contactButton}</div></section>`;

const home = `
<section class="hero">
  <picture><source media="(max-width: 700px)" srcset="${DIR}/assets/hero-small.webp">${img('hero', 'A large group in colorful shirts cheering on a hillside as dodgeballs fly overhead', 'fetchpriority="high" width="2000" height="1500"')}</picture>
  <div class="hero-text"><h1>Event Planner for FUN!</h1><p>Corporate Team Building &amp; Customizable Events</p></div>
</section>
<section class="gold services"><h2 class="center">Our Services</h2>
  <div class="columns">
    <article><div class="collage collage-a">${img('team-boxes', 'Two people building towers from TMT cardboard boxes')}${img('segways', 'A group playing Segway polo on a field')}</div>
      <h3>Corporate Team Building</h3>
      <p>We specialize in creating unforgettable team-building and team bonding experiences for companies across the Bay Area. Our activities are designed to spark connection and collaboration. Whether it’s athletic, artistic, or strategic, it’s gonna be fun! From games and challenges to catered meals, drinks, and prizes; we take care of every detail so your team can simply show up and enjoy. Explore our unique options in the ${BUILDER}.</p>
      <a class="button" href="${SHOP}">${BUILDER}</a></article>
    <article><div class="collage collage-b">${img('boat', 'A group in front of a boat under the Bay Bridge')}${img('wedding', 'A wedding ceremony by the water')}</div>
      <h3>Customizable Events</h3>
      <p>Planning a celebration? We bring the fun to you! From birthdays and weddings to private parties and community events, we design interactive experiences that keep guests engaged and smiling. Our team can provide food stations, drinks, supplies, and activities. Book us anywhere in the Bay Area or at our own warehouse venue in Oakland.</p>
      <a class="button" href="${WAREHOUSE}">Book Warehouse</a></article>
  </div>
</section>
<section class="offering">
  <svg viewBox="0 -34 1280 244" role="img" aria-label="New Offering!"><path id="wave" d="M-60 185 C 180 185 380 40 600 40 S 1000 185 1340 150" fill="none"/><text><textPath href="#wave">New Offering! &#160;New Offering! &#160;New Offering! &#160;New Offering!</textPath></text></svg>
  <div class="split">${img('jack-london', 'An archer taking aim at targets on the grass near Jack London Square')}
    <div class="center"><p>Our <strong>Jack London Adventures</strong> bring ${NAME} to life with interactive games and activities around Jack London Square and our Warehouse HQ. Perfect for company offsites, private events, or a day out with friends.</p>
    <a class="button" href="${ADVENTURES}">See Adventures</a></div></div>
</section>
<section class="navy occasion">${img('occasion', 'A lawn covered in colorful cones during a game, with a dog asleep in the foreground')}
  <div class="card"><h2>Options for Any Occasion</h2><p>TMT offers high quality, unique social events. Mixing games, sports, community service, adventure and collaborative learning, we create the perfect combination of activities for your company or group. From company-wide offsites to intimate gatherings, we can accommodate any size, age range or activity level.</p></div>
</section>
<section class="quote">${animated('quote', '')}
  <blockquote><p>“You won’t know where you’re going, you won’t know what you’re doing, but you’re going to remember it for years to come!”</p><footer>– Deborah W.</footer></blockquote>
</section>
<section class="blush center"><h2>Clients Who Trust Us</h2>${img('clients', 'Adobe, Google, Autodesk, Airbnb, Microsoft, June, Facebook, Netflix and other client logos', 'loading="lazy" class="clients"')}</section>`;

const about = `
<section class="gold"><div class="narrow"><h1>About Us</h1><p class="lead">We’re people people. At TMT, we pride ourselves on crafting extraordinary experiences for your community.</p></div></section>
<div class="banner">${img('about-3', 'Three people celebrating around a wooden structure they built together', 'fetchpriority="high"')}</div>
<section class="navy"><div class="split founder"><div><h2>Meet Our Founder</h2>
  <p>${NAME} gives you the ultimate in hands-on, personalized special event experiences.</p>
  <p>It all starts with our Founder and CEO, Tyler Welch. He created the first mystery tour in 2013 as a way to bring friends together for a fantastic adventure — and many years and hundreds of tours later, he continues to share his passion for community and discovery via TMT.</p></div>
  <iframe src="https://www.youtube-nocookie.com/embed/Wicy67Czf-4" title="Video: Tyler’s Mystery Tour" loading="lazy" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>
  <div class="narrow about-more">
  <p>Our unique combination of knowledge and expertise is second to none. Whatever your objectives for your team-building or special event, ${NAME} has you covered.</p>
  <p>We specialize in face-to-face, immersive team building events — but can also design a completely virtual event or conference — or a hybrid event that offers you the best of both worlds.</p>
</div></section>
<div class="banner">${img('about-4', 'A group posing with inflatable bubble soccer suits')}</div>
<section class="gold"><div class="narrow"><h2>Crafting Excellence</h2>
  <p>We don’t offer cookie cutter events. We work hand in hand with you to deliver an event experience that is as unique as your group or organization. Every detail is carefully considered and custom crafted to fit your specific needs.</p>
  <p>Our goal is creative excellence in every event we design, all while producing transformative experiences that exceed our clients’ expectations time after time.</p>
  ${contactButton}</div></section>
<div class="banner">${img('about-5', 'Teams racing swan pedal boats on a lake')}</div>
<section class="blush"><blockquote class="narrow center testimonial"><p>“${NAME} is amazing!</p><p>I wanted to host a custom all-day company picnic, as we do every year. I had heard last year - before I came on - it was a total bust. We had an amazing day with really great BBQ and a really fun game of fort battle to start, as well as my personal favorite, a wipeout inflatable with an all-day operator. Everyone said it was the best one they have had and it made me look good!” – Nirea S.</p></blockquote></section>
<section class="navy"><div class="narrow"><h2>Diversity</h2><p>At ${NAME}, we value and practice diversity and inclusion by embracing the contributions of team members from a wide range of social and cultural backgrounds, as well as a variety of life experiences.</p></div></section>
<section class="gold"><div class="split giving"><div class="stack">${img('about-1', 'Four friends smiling at an outdoor TMT event')}${img('about-2', 'A group in tie-dye shirts on the grass')}</div>
  <div><h2>TMT Blog: Giving back to Givers</h2>
  <p>Hello friends! We here at TMT hope that the New Year is greeting you with an abundance of positivity and excitement. As part of our Giving back to Givers initiative, we recently asked our friends and clients to nominate some local community groups that have been making a meaningful impact and helping to strengthen and support the less fortunate in our community.</p>
  <p>So far we have chosen two groups to recognize and reward with a free TMT event!</p>
  <p><a href="http://www.makinmoves.com/testimonials.html"><strong>Makin’ Moves</strong></a> provides a “free, fun, family fitness experience” and we look forward to engaging their team in some fun physical activities TMT style!</p>
  <p><a href="https://www.instagram.com/the_struggleest20/"><strong>The Struggle</strong></a> hosts charity drives, delivers hot meals to those in need, and provides guidance and support in finding shelter and housing. We are thrilled to celebrate this selfless non-profit with an exciting activity soon!</p>
  <p>If you want to nominate a community group for our next giveaway, please do so <a href="https://docs.google.com/forms/d/e/1FAIpQLSfNMtLtwfaxASlTI_MSuIDSj8B0ZqVeWAx1bx8ehwJ1e90ZfQ/viewform">here</a>! They’ll be considered for the next giveaway!</p>
  <p>Stay tuned for some exciting updates coming soon, including a super awesome “open to the public” Mystery Tour Event we’re cooking up and can’t WAIT to share with you!</p>
  <p>- Joey Nunez, TMT Chieftain of Hype</p></div></div></section>`;

const FORM_ERROR = `Sorry, that didn’t send. Please try again, or call or text us at ${PHONE}.`;
const HEARD_FROM = ['I’ve been to one of your events', 'Friend or coworker', 'Google or another search', 'Yelp', 'Instagram or Facebook', 'LinkedIn', 'AI assistant, such as ChatGPT', 'Somewhere else'];
const contact = `
<section class="navy"><div class="split contact"><div class="contact-intro"><h1>Hosting an Event?</h1>
  <p>Call or text us now: <a href="${TEL}">415-484-5202</a></p>
  <p>You can also open our <a href="${SHOP}">${BUILDER}</a> and chat with us there.</p>
  <p>Alternatively, fill out the form on this page, and we’ll be sure to reply with custom options for your gathering - let’s build something amazing together!</p>
  <p>For general questions about ${NAME}, please check out our <a href="#faq">FAQ below</a>.</p>
  <h2 class="center">Let us plan your ideal team-building or social event!</h2></div>
  <form name="tylers-mystery-tours-contact" method="POST" action="${DIR}/thanks" data-netlify="true" netlify-honeypot="company_site">
    <input type="hidden" name="form-name" value="tylers-mystery-tours-contact"><input type="hidden" name="brand" value="tylers-mystery-tours">
    <input type="hidden" name="source"><input type="hidden" name="campaign"><input type="hidden" name="first_page">
    <p hidden><label>Leave this empty <input name="company_site" tabindex="-1" autocomplete="off"></label></p>
    <div class="pair"><label>First name <input name="first_name" autocomplete="given-name" maxlength="80" required></label>
    <label>Last name <input name="last_name" autocomplete="family-name" maxlength="80" required></label></div>
    <label>Email <input type="email" name="email" autocomplete="email" maxlength="254" required></label>
    <label>Phone <input type="tel" name="phone" autocomplete="tel" maxlength="40" required></label>
    <fieldset><legend>What is your preferred method of contact?</legend>
      ${['Phone', 'Email', 'Either works!'].map(value => `<label class="choice"><input type="radio" name="preferred_contact" value="${value}" required> ${value}</label>`).join('')}</fieldset>
    <label>Please let us know why you are reaching out. <small id="message-help">If contacting for a group event, please tell us about your group and any goals you have in mind</small>
    <textarea name="message" rows="5" maxlength="5000" aria-describedby="message-help" required></textarea></label>
    <label>How did you hear about us? (optional)
    <select name="heard_from"><option value="">Choose one</option>${HEARD_FROM.map(value => `<option>${value}</option>`).join('')}</select></label>
    <p class="note">All fields are required unless marked optional.</p>
    <p class="form-error" role="alert" hidden>${FORM_ERROR}</p>
    <button class="button" type="submit">Submit</button>
  </form></div></section>
<script>
document.forms[0].addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target, button = form.querySelector('button'), error = form.querySelector('.form-error');
  button.disabled = true; button.textContent = 'Sending…'; error.hidden = true;
  (${fillVisitSource})(form);
  try {
    const response = await fetch(form.getAttribute('action'), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(new FormData(form)).toString() });
    if (!response.ok) throw new Error(response.status);
    location.assign('thanks');
  } catch { error.hidden = false; button.disabled = false; button.textContent = 'Submit'; }
});
</script>`;

const pages = [
    { path: '', title: `${NAME} | Team Building & Custom Events in Oakland`, description: 'Event planner for fun: corporate team building and customizable events across the San Francisco Bay Area, from company offsites to private celebrations.', body: home },
    { path: 'about', title: `About — ${NAME}`, description: `Meet the people behind ${NAME}, crafting team-building and special events in the Bay Area since 2013, and read our FAQ.`, body: about },
    { path: 'contact', title: `Contact — ${NAME}`, description: `Plan a team-building or social event with ${NAME}. Call or text ${PHONE}, or send us a message.`, body: contact },
    { path: 'thanks', title: `Thank you — ${NAME}`, noindex: true, body: `<section class="navy tall"><div class="narrow center"><h1>Thank you!</h1><p>Your message is on its way. We’ll get back to you with ideas for your event.</p><p>In a hurry? Call or text <a href="${TEL}">${PHONE}</a>.</p><p><a class="button" href="${SHOP}">Browse the ${BUILDER}</a></p></div></section>` },
    { path: 'murder-mystery', photo: 'murder-mystery', title: `Murder Mystery — ${NAME}`, description: 'An interactive murder mystery with embedded actors, guest roles and puzzles, in person or virtual. A challenging, collaborative team-building or social event.',
        body: activity({ photo: img('murder-mystery', 'A big group playfully striking dramatic poses at a murder mystery party', 'fetchpriority="high"'), title: 'Murder Mystery', body: `
        <h2>The perfect team-building or social event: challenging, collaborative, competitive, and drinking-friendly!</h2>
        <p><strong>Murder Mystery IRL</strong> (2 hours) – An interactive murder mystery puzzle with:</p>${list(['Embedded actors', 'Guest roles and dossiers', 'Simple to complex social logic puzzles', 'Physical interactive components (similar to escape rooms)', 'Surprises along the way!'])}
        <p>Guests can get as involved as they’d like, or just sit back and enjoy the party — our Murder Mystery is easily customizable for your group. Add-ons can include an integrated meal, cocktail bar, and prizes.</p>
        <p><strong>Virtual Murder Mystery</strong> (75 minutes) – A virtual variant of our Murder Mystery, comprised of:</p>${list(['Team collaboration', 'Simple to complex social logic puzzles', 'Physical clues throughout a virtual mansion', 'An unfolding storyline with embedded actors'])}` }) },
    { path: 'fort-battles', photo: 'fort-battles-still', title: `Fort Battles — ${NAME}`, description: 'Dodgeball with a purpose: teams build cardboard forts, then try to knock down the other side’s. Team building, strategy and friendly competition for dozens of players.',
        body: activity({ photo: animated('fort-battles', 'Teams defending cardboard box forts on a sports field', 'fetchpriority="high"'), title: 'Fort Battles', body: `
        <h2>The General Idea</h2><p>Dodgeball with a purpose! This game is a fun — and almost unreasonably entertaining — combination of:</p>${list(['Team Building and Collaboration', 'Planning and Real-time Strategy', 'Friendly Competition'])}
        <h2>Playing the Game</h2><p>Here’s how it goes:</p><ul><li>Groups divide into two or more teams - great for dozens of participants!</li><li>Each team builds a fort out of cardboard boxes.</li><li>Your objective: Destroy the other team’s fort with dodge balls!${list(['Send your opponents to “jail” by hitting them with a dodge ball.', 'Look out, cause if your opponents catch a ball you throw, you’re the one going to jail!', 'Players can be freed from jail when tagged by a teammate.'])}</li><li>The team with the tallest structure at the end of the battle wins!</li></ul><p><strong>Ready to play?!</strong></p>` }) },
    { path: 'archery-tag', photo: 'archery-tag', title: `Archery Tag — ${NAME}`, description: 'Archery Tag is like paintball or dodgeball without the pain, played with soft-tipped arrows. A fun, accessible team game for most age groups.',
        body: activity({ photo: img('archery-tag', 'A large group posing with bows on a lawn', 'fetchpriority="high"'), title: 'Archery Tag', body: `
        <h2>The Game</h2><p>Archery Tag is a competitive team sport similar to paintball or dodgeball (but without the pain!) — that incorporates archery skills as well.</p><p>Players use specially-designed bows and arrows (with soft marshmallow tips) to shoot at the opposing team. Strike an opposing player, and they’re out!</p>
        <h2>Objective</h2><p>Eliminate the other team by getting them all “out” — or knock down their “domino circle.” Last team standing, with their circle intact, wins!</p>
        <p>Archery Tag is:</p>${list(['A fun, accessible game - perfect for most age groups', 'A new twist on a classic team sport', 'A competition that incorporates unique skills'])}<p><strong>Ready to play?!</strong></p>` }) },
    { path: 'segway-polo', photo: 'segway-polo', title: `Segway Polo — ${NAME}`, description: 'Polo on Segways: a fun, accessible team-building game for all fitness levels, with driving practice, equipment and match instruction included.',
        body: activity({ photo: img('segway-polo', 'Players in helmets lined up on Segways holding mallets', 'fetchpriority="high"'), title: 'Segway Polo', body: `
        <p>Segway Polo is a fun and exciting team-building offering on the forefront of the new, alternative sports sector: Super-accessible and perfect for participants of all fitness levels! The sport incorporates Segway technology into a competitive game similar to traditional polo or hockey - but in “3D.” Each event includes:</p>${list(['Intro to driving a Segway and practice time for beginners to “get up to speed”', 'Match instructions / rules and equipment', 'Fun, unique team experience'])}
        <p>Segways provide a balanced playing field for the ultimate evenly-matched, competitive adventure.</p><p>Interested in league play? See our <a href="https://www.segwaypolo.wtf">Segway Polo League</a> for more info.</p>` }) },
    { path: 'communications', title: `Communications — ${NAME}`, description: `How ${NAME} handles communication and event planning, from your first message to event day.`, body: `<section><div class="narrow">
        <h1 class="center">TMT Communication Standards</h1><h2 class="center">Hello Mystery Explorers!</h2>
        <p class="lead center">We’re thrilled you’re considering ${NAME} for your next adventure! We know you’re excited, and so are we. To ensure everyone has a smooth and amazing experience, here’s a little rundown on how we handle communications and event planning.</p>
        <h3>Getting Started (Sales &amp; Initial Contact):</h3><p>When you first reach out, we’re on it! We typically respond within 1-2 hours to chat about your preferences and whip up some fantastic recommendations just for you.</p>
        <h3>After Our Initial Chat (General Inquiries):</h3><p>Once we’ve had our first conversation, our usual response time is within 1-2 business days. If it’s not super urgent, please allow 1-2 business days for us to get back to you with a comprehensive reply. We promise it’s worth the wait!</p>
        <h3>How We Prioritize Our Awesome Events:</h3><p>We give a little extra love to clients who have already paid their deposits and whose event dates are coming up soon. It’s our way of ensuring every detail is perfect for those immediate adventures!</p>
        ${list(['<strong>Securing Your Date:</strong> A down-payment guarantees your event date! We’re committed to fully planning and detailing your event to our “guest experience” satisfaction standards. Your peace of mind is our priority!', '<strong>Events Booked More Than 2 Weeks Out:</strong> We’ll finalize the core details within 1 week of booking, and then we’ll fine-tune everything to perfection in the following days.', '<strong>Events Booked Less Than 2 Weeks Out:</strong> We’re on a mission to get things done quickly! Core details will typically be finalized within 1-2 days, with fine-tuning completed in another 1-2 days. We’re speedy when you need us to be!'])}
        <h3>For Urgent Matters:</h3><p>If you have something urgent, please mark it as such in your email, phone call, or text. We’ll do our absolute best to respond promptly. For accurate documentation and communication, email is always best. We’re also happy to jump on video calls, meet in person (if possible!), or chat on the phone to nail down core details or fine-tune plans—whatever works best for you!</p>
        <p>We truly value all our clients and manage our events to accommodate everyone’s needs. These methods help us provide the best service and meet industry standards. Sometimes, we might respond quickly to a non-urgent inquiry, but then follow up with a more comprehensive response within our typical 1-2 day turnaround.</p>
        <p>Thank you so much for taking the time to understand our communication standards. We’re always eager to hear your feedback and are constantly adapting to your needs and requests. Your input helps us make ${NAME} even better!</p></div></section>` },
    { path: 'shipping-and-return-policy', title: `Shipping and Return Policy — ${NAME}`, description: `Delivery, deposit and refund terms for events booked with ${NAME}.`, body: `<section><div class="narrow"><h1>${NAME} Full Shipping &amp; Return Policy</h1>${list([
        `Delivery and tax are included in the price of all physical goods (several <a href="${SHOP}">food &amp; drink &amp; add-ons</a> with “physical good” in the description) to be fulfilled during an event booking.`,
        'Delivery on services is included for Oakland and San Francisco. For other areas, the travel fee add-on is required.',
        '35% is due to book an event of all products, both services and physical, for an event.',
        'Bookings include all planning, preparation, delivery, setup, and hosting.',
        'Bookings are fully refundable within 30 days, except within 7 days of event.',
        'Returns post-event are not accepted.'])}</div></section>` },
    // Pages of the Jack London Square mystery game. Players may reach them from printed
    // clues, so the addresses must not change; search engines are asked to skip them.
    { path: 'the-brief', title: `The Brief — ${NAME}`, noindex: true, body: `<section class="paper"><div class="brief">${img('top-secret', 'Top secret')}
        <p>Agents in training, we have received intel that there is a notorious villain on the rise by the name of Myster SanFrancisco. We need you to go undercover and attend a special event in Jack London Square, where you will have the chance to track down clues and solve puzzles that will help you thwart the criminal’s plan.</p>
        <p>We know that they intend to meet with a henchman during the time of our event to pull off their heist. <em>You need to figure out who the contact is, what their scheme is, and where they are meeting to</em> intercept this henchman.</p>
        <p>Remember that you are not law enforcement, so you’ll need to prove that you have the right guy before attempting to intercept. <em>Keep an eye out for our magnifying glass symbol.</em> We have placed them around the area near your leads.</p>
        ${img('petroglyph', 'Magnifying glass over a street map, circled by an arrow')}
        <p>This mission will require all of your cunning and resourcefulness. The villain is clever and won’t go down without a fight, so you’ll need to stay on your toes.</p><p>Good luck, Agent. We’re counting on you.</p>
        <p class="center">These are the three locations we have been monitoring suspicious activity. Visit each of them and follow the leads.</p>
        <p class="center">REMEMBER: if you ever get lost and need some help, reach out to the TMT detective line by texting “Mystery” and your question to <a href="sms:+14154845202">${PHONE}</a></p>
        ${img('locations', 'Three instant photos: yellow benches by the water, a carved tree, and a colorful brick building', 'class="wide"')}</div></section>` },
    { path: 'riddle-intro-page-1-1', title: `Riddle — ${NAME}`, noindex: true, body: `<section class="riddle"><div class="split"><div><p>Hello Player.</p><p>I know you’re looking for me. To find me, you’ll have to prove yourself as the world’s greatest detective.</p><p>I have hidden several riddles around Jack London square. The answer to each riddle will lead you to your next location. Fair warning: none of these riddles are easy. Don’t expect me to hold your hand. You are trying to thwart my boss, after all.</p><p>Good luck, you’ll need it.</p></div>
        <p class="verse">Reaching stiffly for the sky,<br>I bare my fingers when it’s cold.<br>In warmth I wear an emerald glove,<br>and in between I dress in gold.<br>What am I?</p></div></section>` },
    { path: 'riddle-intro-page-1', title: `Riddle — ${NAME}`, noindex: true, body: `<section class="riddle"><p class="verse">I march before armies,<br>a thousand salute me.<br>My fall can bring victory,<br>but no one would shoot me.<br>The wind is my lover, one-legged am I.<br>Name me and see me at home in the sky.<br>What am I?</p></section>` },
    { path: 'riddle-intro-page-1-2-1', title: `Location — ${NAME}`, noindex: true, body: `<section class="matrix">${img('location-1', 'A wall of hand-painted peace tiles')}</section>` },
    { path: 'riddle-intro-page-1-2-1-1', title: `Location — ${NAME}`, noindex: true, body: `<section class="matrix"><div class="clue">${img('location-2', 'A rocky fountain in a waterfront plaza')}${img('code', 'Faint green digits: 5 2 0 3')}</div></section>` },
    { path: '404', title: `Page not found — ${NAME}`, noindex: true, absoluteLinks: true, body: `<section class="navy tall"><div class="narrow center"><h1>This one’s a mystery</h1><p>We couldn’t find that page.</p><p><a class="button" href="./">Back to the homepage</a></p></div></section>` },
];

// Old addresses that no longer have a page. Targets starting with / stay on this site.
const redirects = [
    ['/home', '/'], ['/index.html', '/'], ['/book-us', '/contact'], ['/fort-battle-html-test', '/fort-battles'],
    ['/mrsf', '/'], ['/test-gallery', '/'], ['/faq', '/about#faq'],
    ['/build', '/shop'], ['/test-album', '/shop'], ['/cart', '/shop'], ['/catalog', '/shop'], ['/catalog/*', '/shop'],
    // Shared WTFun links opened on this domain by mistake.
];

const attr = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// The app addresses plans and shops as /?session=… and so on. On this domain that is the
// homepage, so it passes them on to the shop page.
const forwardAppLinks = `<script>if (['session','shop','shopId','openItem','view','invite_token','invite','stream','token','payment_success'].some(key => new URLSearchParams(location.search).has(key)) && location.pathname === '/') location.replace('/shop' + location.search + location.hash)</script>`;

// Shows the label from the last visit straight away, so the name doesn't change while reading.
export const showShopLabel = root => `<script>try { const label = localStorage.getItem('shopLabel'); if (label) ${root}.querySelectorAll('[data-shop-label]').forEach(el => { el.textContent = label; }); } catch {}</script>`;

// The site's header. `link` turns a page's path into its address.
function header(current, link = path => path || './') {
    const nav = (path, label) => `<a href="${link(path)}"${current === path ? ' aria-current="page"' : ''}>${label}</a>`;
    return `<header class="site"><a class="logo" href="${link('')}">${img('logo', NAME, 'width="900" height="132"')}</a>
<nav aria-label="Main">${nav('', 'Home')}${nav('shop', BUILDER)}${nav('about', 'About')}${nav('contact', 'Contact')}</nav></header>`;
}

// The picture shown when a page is shared: the activity's own photo, cropped to size.
const shareImage = (page, base) => page.photo ? `${base}/.netlify/images?url=${DIR}/assets/${page.photo}.webp&w=1200&h=630&fit=cover&fm=jpg` : `${base}${DIR}/assets/share.jpg`;

function render(page, brand, base) {
    const url = `${base}/${page.path}`;
    const schema = page.path === '' ? `<script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org', '@type': 'Organization', '@id': `${base}/#business`, name: brand.name, url: `${base}/`,
        logo: `${base}${DIR}/assets/logo.webp`, telephone: '+1-415-484-5202', email: brand.sender.email,
        address: { '@type': 'PostalAddress', addressLocality: 'Oakland', addressRegion: 'CA', addressCountry: 'US' }, sameAs: SOCIAL.map(([, link]) => link),
    }).replace(/</g, '\\u003c')}</script>` : '';
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${attr(page.title)}</title>${page.description ? `<meta name="description" content="${attr(page.description)}">` : ''}
${page.noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${url}">`}
<meta property="og:type" content="website"><meta property="og:site_name" content="${attr(brand.name)}"><meta property="og:title" content="${attr(page.title)}"><meta property="og:url" content="${url}">${page.description ? `<meta property="og:description" content="${attr(page.description)}">` : ''}
<meta property="og:image" content="${attr(shareImage(page, base))}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/webp" href="${DIR}/assets/favicon.webp"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Alegreya+Sans:wght@300;400;700&family=Open+Sans:ital,wght@0,600;0,700;1,700&family=Poppins:wght@500&display=swap">
<script src="/theme.js"></script><link rel="stylesheet" href="${DIR}/site.css">
<script>document.documentElement.classList.add('reveal')</script><script type="module" src="${DIR}/site.js" onerror="document.documentElement.classList.remove('reveal')"></script>${visitSourceScript}${schema}${page.path === '' ? forwardAppLinks : ''}</head>
<body><a class="skip" href="#main">Skip to content</a>
${header(page.path)}
<main id="main">${page.body}
<section class="faq" id="faq"><h2>Frequently Asked Questions</h2>${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</section></main>
<footer class="site"><div><p><strong>${NAME}</strong><br>Oakland, California<br><a href="${TEL}">${PHONE}</a></p>
<ul>${SOCIAL.map(([label, link]) => `<li><a href="${link}">${label}</a></li>`).join('')}</ul></div>
<p>© ${new Date().getFullYear()} ${NAME}. All rights reserved. <a href="shipping-and-return-policy">Booking &amp; refund policy</a></p>
<p><a href="https://whatthefun.wtf/">Powered by WTFun</a></p></footer><div class="theme-picker-foot" data-theme-picker></div>${showShopLabel('document')}</body></html>
`;
    // The not-found page can appear at any depth, where relative links would break.
    return page.absoluteLinks ? html.replace(/href="(?:\.\/|([a-z][a-z-]*))"/g, (_match, path = '') => `href="${base}/${path}"`) : html;
}

const shop = {
    title: `Event Builder — ${NAME}`,
    description: `Browse ${NAME} activities, venues, food and extras, and build your event plan.`,
    fonts: 'https://fonts.googleapis.com/css2?family=Alegreya+Sans:wght@400&display=swap',
};

export default { pages, redirects, render, header, shop, showShopLabel, visitSourceScript };
