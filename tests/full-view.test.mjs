import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TMT_FAQ, brandStory, fillWith, splitTraits } from '../utils/brandStory.mjs';
import { SHARE_BRANDS, WTFUN } from '../utils/shareBrand.mjs';
import { applyCloudinaryFitTransform } from '../utils/imageOptimizer.js';

test('an activity’s own words come first and the website’s only fill the gaps', () => {
    const own = [{ text: 'general', general: true }, { text: 'about this', general: false }];
    assert.deepEqual(fillWith(own, [{ text: 'site 1' }, { text: 'site 2' }], 3).map(entry => entry.text), ['about this', 'general', 'site 1']);
    const plenty = [1, 2, 3, 4].map(text => ({ text }));
    assert.equal(fillWith(plenty, [{ text: 'site' }], 3).length, 4);
    assert.deepEqual(fillWith([], undefined), []);
});

test('traits at the start of a description are split off, other brackets are left alone', () => {
    const text = '(collaborative, competitive, engaging) - Build a fort.';
    const { traits, length } = splitTraits(text);
    assert.deepEqual(traits, ['collaborative', 'competitive', 'engaging']);
    assert.equal(text.slice(length), 'Build a fort.');
    assert.equal(splitTraits('(This one is only offered during the summer months) Swim.').length, 0);
    assert.equal(splitTraits('Swim (outdoors).').length, 0);
});

test('only a brand’s own items use its storewide words', () => {
    assert.ok(brandStory(SHARE_BRANDS[0]));
    assert.equal(brandStory(WTFUN), null);
    const { faqs, quotes, photos } = brandStory(SHARE_BRANDS[0]);
    assert.ok(faqs.every(({ question, answer }) => TMT_FAQ.some(([q, a]) => q === question && a === answer)));
    assert.ok(quotes.every(({ text, credit }) => text && credit));
    for (const photo of Object.values(photos).flat()) assert.ok(fs.existsSync(new URL(`..${photo}`, import.meta.url)), photo);
});

test('the item window shows a still of a video used as a photo', () => {
    const video = applyCloudinaryFitTransform('https://res.cloudinary.com/x/video/upload/v1/a.mov', 'w_1200,c_fit,f_auto');
    assert.match(video, /\/upload\/w_1200,c_fit,f_jpg\/v1\/a\.mov$/);
    assert.match(applyCloudinaryFitTransform('https://res.cloudinary.com/x/image/upload/v1/a.jpg', 'w_1200,c_fit,f_auto'), /f_auto/);
});
