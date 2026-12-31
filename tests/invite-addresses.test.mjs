import test from 'node:test';
import assert from 'node:assert/strict';
import { readAddresses } from '../utils/planInviteRoster.js';

test('addresses are read however they were pasted', () => {
    assert.deepEqual(readAddresses('a@x.com, "Bo Lee" <bo@x.com>;\nmailto:c@x.co.uk.  A@X.com'), { emails: ['A@X.com', 'bo@x.com', 'c@x.co.uk'], wrong: [] });
    assert.deepEqual(readAddresses('a@x.com bo@x'), { emails: ['a@x.com'], wrong: ['bo@x'] });
    assert.deepEqual(readAddresses('hello').wrong, ['hello']);
    assert.deepEqual(readAddresses(' \n'), { emails: [], wrong: [] });
});
