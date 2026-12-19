import test from 'node:test';
import assert from 'node:assert/strict';

test('older saves are preserved until a fresh LZ-01 colony writes v4', async () => {
    const values = new Map();
    globalThis.window = {
        innerWidth: 1024,
        innerHeight: 768,
        devicePixelRatio: 1,
        addEventListener() {},
        localStorage: {
            getItem: (key) => values.get(key) ?? null,
            setItem: (key, value) => values.set(key, String(value)),
            removeItem: (key) => values.delete(key),
        },
    };
    const context = new Proxy({}, {
        get: (_, key) => key === 'createRadialGradient' || key === 'createLinearGradient'
            ? () => ({ addColorStop() {} })
            : () => {},
    });
    globalThis.document = { createElement: () => ({ getContext: () => context }) };

    const { ActiveSave } = await import('../src/sim/save.js');
    const { GameState } = await import('../src/sim/state.js');
    const { LANDING_ZONES } = await import('../src/data/config.js');
    const { BaseBuilderEngine } = await import('../src/phases/builder.js');

    const legacy = JSON.stringify({ version: 3, phase: 'BASE_BUILDER' });
    values.set(ActiveSave.STORAGE_KEY, legacy);
    values.set('regolith_first_step_slot_legacy', legacy);
    GameState.phase = 'BASE_BUILDER';
    GameState.committedSite = LANDING_ZONES.find((site) => site.id === 'south-pole-rim');

    assert.equal(ActiveSave.getActiveSaveStatus(), 'reset_required');
    assert.equal(ActiveSave.getSlotSaveStatus('legacy'), 'reset_required');
    assert.equal(ActiveSave.resume(), false);
    assert.equal(ActiveSave.importJSON(legacy), false);
    assert.equal(ActiveSave.importJSON(legacy, { loadNow: false }), false);
    assert.equal(ActiveSave.loadSlot('legacy'), false);
    assert.equal(ActiveSave.importJSON(JSON.stringify({ version: 2 }), { loadNow: false }), false);
    assert.equal(ActiveSave.save('pre-reset-test'), false);
    assert.equal(ActiveSave.saveToSlot('legacy', 'Updated legacy slot'), null);
    assert.equal(values.get(ActiveSave.STORAGE_KEY), legacy);
    assert.equal(values.get('regolith_first_step_slot_legacy'), legacy);

    BaseBuilderEngine.initColony(null, {}, 'standard', false, null);
    assert.equal(ActiveSave.save('fresh-lz01-test'), true);
    const fresh = JSON.parse(values.get(ActiveSave.STORAGE_KEY));
    assert.equal(fresh.version, 4);
    assert.equal(ActiveSave.importJSON(fresh), true);
    assert.equal(values.get('regolith_first_step_slot_legacy'), legacy);
});
