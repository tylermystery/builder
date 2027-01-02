// Emails about deliveries. Each person gets their own, so nobody sees anyone else's address.
import sgMail from '@sendgrid/mail';
import emailConfig from './email-config.js';
import { shell } from './ticket-email.mjs';

const money = cents => `$${(cents / 100).toFixed(2)}`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
const oneLine = value => String(value).replace(/[\r\n]+/g, ' ');
const COLOUR = '#5b3fa6';
const base = () => process.env.URL || 'https://whatthefun.wtf';

export function buildDeliveryEmails(kind, { order, email, phone, store, people = [], person, reviewers = [] }, site = base()) {
    const track = order && `${site}/delivery?order=${order.id}&key=${order.key}`;
    const items = order?.lines?.map(line => `${line.quantity} × ${line.name}`).join(', ');
    const make = ({ to, subject, title, lead, rows = [], button, link, replyTo, from = order?.storeName }) => ({
        to, subject: oneLine(subject), from: emailConfig.buildFrom(from), ...(replyTo && { replyTo }),
        text: [title, lead, ...rows.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`), `${button}: ${link}`].join('\n\n'),
        html: shell({ title, lead: `<p style="margin:0;">${esc(lead)}</p>`, rows, button, link, colour: COLOUR }),
    });
    const facts = order && [['Order', order.code], ['Items', items], ['Deliver to', order.address], ['Total', order.totalCents && `${money(order.totalCents)}, ${order.payName}`]];
    const storeEmail = emailConfig.orderNotificationEmail(store);
    const test = order?.test ? '[Test] ' : '';

    if (kind === 'placed') {
        const pay = order.paymentStatus === 'paid' ? 'It’s paid.' : order.payMethod === 'in-person' ? 'Pay when it arrives.' : `Send ${money(order.totalCents)} with ${order.payName} to confirm it. The order page shows how.`;
        return [
            make({ to: email, subject: `${test}Your order from ${order.storeName}`, title: 'Order sent', lead: `${order.storeName} has your order and will confirm it shortly. ${pay}`, rows: [...facts, ['Estimate', `${order.quoted} once confirmed`]], button: 'Follow your order', link: track, replyTo: storeEmail }),
            make({ to: storeEmail, subject: `${test}New delivery order: ${order.name}`, title: 'New delivery order', lead: 'Accept it on your store dashboard, and people nearby can pick it up.', rows: [...facts, ['Payment', order.paymentStatus === 'paid' ? 'Paid by card' : `Not paid yet (${order.payName})`], ['Customer', `${order.name}, ${phone}, ${email}`], ['Note', order.note]], button: 'Open the dashboard', link: `${site}/store-dashboard.html?storeId=${order.storeId}#delivery`, replyTo: email }),
        ];
    }
    if (kind === 'on-the-way') return [make({ to: email, subject: `${test}On the way: your order from ${order.storeName}`, title: 'On the way', lead: `${order.provider?.name || order.storeName} picked up your order.`, rows: facts.slice(0, 3), button: 'See when it arrives', link: track })];
    if (kind === 'cancelled') {
        const refund = order.paymentStatus === 'paid' ? ` ${order.storeName} will refund your payment.` : ' Please don’t send a payment for it.';
        return [
            make({ to: email, subject: `${test}Order cancelled: ${order.storeName}`, title: 'Order cancelled', lead: `${order.storeName} couldn’t complete your order.${refund}`, rows: facts.slice(0, 2), button: 'See the order', link: track }),
            ...(person ? [make({ to: person.email, subject: `${test}Delivery cancelled: ${order.storeName}`, title: 'Delivery cancelled', lead: `${order.storeName} cancelled order ${order.code}. You don’t need to pick it up.`, button: 'Your deliveries', link: `${site}/deliver-with-us` })] : []),
        ];
    }
    if (kind === 'offer') {
        return people.map(({ name, email: to }) => make({ to, subject: `${test}Delivery nearby: ${money(order.earnCents)} from ${order.shop.name}`, title: 'A delivery near you', lead: `${name.split(' ')[0]}, the first person to take it gets it.`, rows: [['Pick up', `${order.shop.name}, ${order.shop.address}`], ['Distance', `${order.miles} miles from the shop`], ['You earn', `${money(order.earnCents)}${order.tipCents ? `, with a ${money(order.tipCents)} tip` : ''}`]], button: 'See the delivery', link: `${site}/deliver-with-us` }));
    }
    if (kind === 'applied') return reviewers.map(to => make({ to, subject: `Someone wants to deliver: ${person.name}`, title: 'Someone wants to deliver', lead: `${person.name} signed up to deliver for local shops.`, rows: [['Email', person.email], ['Phone', person.phone], ['Travels by', person.mode], ['Starts from', person.start], ['About them', person.about]], button: 'Approve or decline', link: `${site}/deliver-with-us`, from: null }));
    if (kind === 'approved') return [make({ to: person.email, subject: 'You’re approved to deliver', title: 'You’re approved to deliver', lead: 'Say when you’re available, and deliveries near you show up.', button: 'Start delivering', link: `${site}/deliver-with-us`, from: null })];
    return [];
}

export async function sendDeliveryEmail(kind, details) {
    const messages = buildDeliveryEmails(kind, details);
    if (!messages.length) return;
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    const results = await Promise.allSettled(messages.map(message => sgMail.send({ ...message, trackingSettings: { clickTracking: { enable: false } } })));
    const failed = results.find(({ status }) => status === 'rejected');
    if (failed) throw failed.reason;
}
