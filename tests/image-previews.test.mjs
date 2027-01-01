import test from 'node:test';
import assert from 'node:assert/strict';
import { previewImageUrl } from '../utils/imageOptimizer.js';

const cloud = 'https://res.cloudinary.com/demo';

test('a Cloudinary preview is tiny and keeps the picture\'s shape', () => {
    assert.equal(previewImageUrl(`${cloud}/image/upload/v1/a.jpg`), `${cloud}/image/upload/c_limit,w_64,h_64,q_auto:low,f_auto/v1/a.jpg`);
    assert.equal(previewImageUrl(`${cloud}/image/upload/w_900,h_900,c_fit,f_auto,q_auto/v1/a.jpg`), previewImageUrl(`${cloud}/image/upload/v1/a.jpg`), 'an earlier size is replaced, not added to');
});

test('moving pictures are previewed as a still', () => {
    for (const url of [`${cloud}/image/upload/v1/a.gif`, `${cloud}/video/upload/v1/a.mov`, `${cloud}/video/upload/f_auto,w_300/v1/a.mp4`]) {
        assert.match(previewImageUrl(url), /\/upload\/c_limit,w_64,h_64,q_auto:low,f_jpg\/v1\//);
    }
});

test('an Airtable original is never its own preview', () => {
    const url = previewImageUrl('https://v5.airtableusercontent.com/v3/u/1/2/photo');
    assert.match(url, /^\/\.netlify\/images\?/);
    assert.match(url, /w=64&h=64/);
});

test('no preview is offered for anything else', () => {
    for (const url of ['', null, undefined, 'https://example.com/a.jpg']) assert.equal(previewImageUrl(url), '');
});
