import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { CONFIDENCE_TIERS, MATURITY_BATCH_SIZE, confidenceTier, getDefaultMaturity, isDraftMaturity, maturityItemId, sharedMaturityItemId } from '../utils/itemMaturity.mjs';

test('item text surfaces batch shared reads and update immediately after a maturity save', async () => {
    const elements = new Set();
    const timeouts = [];
    const requests = [];
    const catalogId = 'recCatalog1111111';
    const customId = 'manual-add-123456';
    const surface = () => ({
        setAttribute() { elements.add(this); },
        removeAttribute() { elements.delete(this); },
        classList: { toggle(name, enabled) { this[name] = enabled; }, remove(name) { delete this[name]; } }
    });
    const source = readFileSync(new URL('../components/itemDraftPaper.js', import.meta.url), 'utf8')
        .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
    const { applyItemDraftPaper, clearItemDraftPaper, refreshItemDraftPaper } = runInNewContext(`${source}\n({ applyItemDraftPaper, clearItemDraftPaper, refreshItemDraftPaper })`, {
        CONFIDENCE_TIERS, MATURITY_BATCH_SIZE, confidenceTier, getDefaultMaturity, isDraftMaturity, maturityItemId, sharedMaturityItemId,
        saveSharedItemMaturity: async () => { throw new Error('not used'); },
        document: { querySelectorAll: () => elements, addEventListener() {} },
        setTimeout: callback => timeouts.push(callback),
        getMaturityScore: id => id === customId ? 0.79 : 0,
        getSharedItemMaturities: async ids => {
            requests.push(Array.from(ids));
            return { [catalogId]: 80, [customId]: null };
        }
    });

    const catalog = surface();
    const copy = surface();
    const custom = surface();
    const closedModal = surface();
    applyItemDraftPaper(catalog, { id: catalogId });
    applyItemDraftPaper(copy, { id: 'plan-instance-demo', planSourceId: catalogId });
    applyItemDraftPaper(custom, { id: customId });
    applyItemDraftPaper(closedModal, { id: customId });
    clearItemDraftPaper(closedModal);
    assert.equal(timeouts.length, 1);
    timeouts.shift()();
    await Promise.resolve();

    assert.deepEqual(requests, [[catalogId, customId]]);
    assert.equal(catalog.classList['item-draft-paper'], false);
    assert.equal(copy.classList['item-draft-paper'], false);
    assert.equal(custom.classList['item-draft-paper'], true);
    assert.equal(closedModal.classList['item-draft-paper'], undefined);

    refreshItemDraftPaper(catalogId, 79);
    assert.equal(catalog.classList['item-draft-paper'], true);
    assert.equal(copy.classList['item-draft-paper'], true);
    refreshItemDraftPaper(catalogId, 100);
    assert.equal(catalog.classList['item-draft-paper'], false);
    assert.equal(copy.classList['item-draft-paper'], false);
});
