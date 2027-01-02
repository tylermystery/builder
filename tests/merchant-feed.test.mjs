import test from 'node:test';
import assert from 'node:assert/strict';
import { createMerchantFeedHandler, findPhoto, isForSale } from '../netlify/functions/merchant-feed.mjs';
import { priceNumber } from '../utils/itemPrice.mjs';

const item = (id, fields) => ({ id, fields: { Name: id, Price: '10', 'Media Tags': 'glass', ...fields } });
const get = (options, method = 'GET') => createMerchantFeedHandler({ loadPhoto: async tags => tags ? 'https://img.test/a.jpg?a=1&b=2' : null, ...options })(
    new Request('https://whatthefun.wtf/merchant-feed.xml', { method }));

test('prices are read however they were typed', () => {
    assert.deepEqual(['$1,200.00', '40', '$38', 2.5, '', undefined, 'TBD', '-25'].map(priceNumber), [1200, 40, 38, 2.5, 0, 0, 0, -25]);
});

test('only priced things people can still buy are listed', () => {
    const today = '2026-12-27';
    assert.equal(isForSale(item('Karaoke'), today), true);
    assert.equal(isForSale(item('x', { Name: 'Mixology' }), today), false, 'its page asks for an age, which Google does not accept');
    assert.equal(isForSale(item('Gala', { Date: '2026-12-27', 'Item Type': 'Event' }), today), true);
    for (const fields of [{ Price: undefined }, { Price: '$0' }, { Price: '-25' }, { Name: undefined }, { Name: 'Untitled Event' }, { Date: '2026-07-19' },
        { 'Item Type': 'Grouping' }, { 'Item Type': 'Project' }, { 'Item Type': 'Donation' }]) assert.equal(isForSale(item('x', fields), today), false, JSON.stringify(fields));
});

test('the feed has every required field, escaped, and leaves out items without a photo', async () => {
    const response = await get({ loadItems: async () => [
        item('recA', { Name: 'Salt & <Pepper>', Price: '$1,200.00', Description: '**Fun**', Categories: 'Activities, Creative', Subcategories: 'Art', Rankings: '{"Tags":["Craft"]}' }),
        item('recB', { Name: 'No photo', 'Media Tags': undefined }),
    ] });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/xml/);
    const xml = await response.text();
    assert.equal(xml.match(/<item>/g).length, 1);
    for (const line of ['<g:title>Salt &amp; &lt;Pepper&gt;</g:title>', '<g:price>1200.00 USD</g:price>', '<g:description>Fun</g:description>', '<g:product_type>Activities &gt; Art</g:product_type>',
        '<g:link>https://whatthefun.wtf/item/salt-pepper-craft-recA</g:link>', '<g:image_link>https://img.test/a.jpg?a=1&amp;b=2</g:image_link>', '<g:identifier_exists>no</g:identifier_exists>']) assert.ok(xml.includes(line), line);
});

test('a failed lookup asks Google to come back instead of dropping products', async () => {
    const down = async () => { throw new Error('secret detail'); };
    for (const options of [{ loadItems: down }, { loadItems: async () => [item('recA')], loadPhoto: down }]) {
        const response = await get(options);
        assert.equal(response.status, 503);
        assert.ok(!(await response.text()).includes('secret detail'));
    }
    await assert.rejects(findPhoto('glass', async () => new Response('', { status: 429 })));
    assert.equal((await get({ loadItems: down }, 'POST')).status, 405);
});

test('photos match every tag and are sized without cropping', async () => {
    let sent;
    const fetcher = async (url, options) => { sent = JSON.parse(options.body); return Response.json({ resources: [{ secure_url: 'https://res.cloudinary.com/x/image/upload/v1/a.heic' }] }); };
    assert.equal(await findPhoto('food, "drink', fetcher), 'https://res.cloudinary.com/x/image/upload/c_limit,w_1200,h_1200,f_jpg,q_auto/v1/a.heic');
    assert.equal(sent.expression, 'resource_type:image AND tags:"food" AND tags:"drink"');
    assert.equal(await findPhoto('', fetcher), null);
});
