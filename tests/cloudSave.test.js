import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const mock = {
    user: { uid: 'player-1' },
    document: null,
    localSave: { version: 4 },
    writes: 0,
    saveStatus: 'missing',
};
globalThis.cloudSaveTestMock = mock;
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL?.endsWith('/src/sim/cloudSave.js') ||
            context.parentURL?.endsWith('/src/sim/identity.js')) {
            if (specifier === '../firebase.js') return { url: 'mock:firebase', shortCircuit: true };
            if (specifier === './save.js') return { url: 'mock:save', shortCircuit: true };
            if (specifier === 'firebase/firestore') return { url: 'mock:firestore', shortCircuit: true };
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        const sources = {
            'mock:firebase': `
                export const getFirebaseAuth = async () => ({ currentUser: globalThis.cloudSaveTestMock.user });
                export const getFirebaseDatabase = async () => ({});
            `,
            'mock:save': `
                export const ActiveSave = {
                    importJSON(payload) {
                        const version = JSON.parse(payload).version;
                        globalThis.cloudSaveTestMock.saveStatus = version > 0 && version < 4
                            ? 'reset_required' : version === 4 ? 'current' : 'invalid';
                        return globalThis.cloudSaveTestMock.saveStatus === 'current';
                    },
                    getLastSaveStatus() { return globalThis.cloudSaveTestMock.saveStatus; },
                    load() { return globalThis.cloudSaveTestMock.localSave; },
                };
            `,
            'mock:firestore': `
                const mock = globalThis.cloudSaveTestMock;
                export const doc = (_db, collection, uid) => ({ collection, uid });
                export const serverTimestamp = () => 'timestamp';
                export const getDoc = async () => ({
                    exists: () => mock.document !== null,
                    data: () => mock.document,
                });
                export const setDoc = async (_ref, data) => {
                    mock.writes++;
                    mock.document = data;
                };
                export const runTransaction = async (_db, callback) => callback({
                    get: getDoc,
                    set: (_ref, data) => {
                        mock.writes++;
                        mock.document = data;
                    },
                });
            `,
        };
        if (sources[url]) return { format: 'module', source: sources[url], shortCircuit: true };
        return nextLoad(url, context);
    },
});

const { CloudSave } = await import('../src/sim/cloudSave.js');
const { ensureStudioProfile } = await import('../src/sim/identity.js');
let status;
CloudSave.setStatusHandler((message, isError, state) => {
    status = { message, isError, state };
});

function reset() {
    CloudSave.setCurrentUser(null);
    mock.user = { uid: 'player-1' };
    mock.document = null;
    mock.localSave = { version: 4 };
    mock.writes = 0;
    CloudSave.setCurrentUser(mock.user);
}

test('a failed check remains an error after a local save, and retry checks the same UID', async () => {
    reset();
    let attempts = 0;
    const failed = await CloudSave.checkAccount(mock.user.uid, async ({ waitFor }) => {
        attempts++;
        await waitFor(() => Promise.reject(Object.assign(new Error('offline'), { code: 'unavailable' })));
    });
    assert.equal(failed, false);
    assert.equal(status.state, 'error');
    const errorMessage = status.message;
    CloudSave.onLocalSave('manual', '{"version":4}');
    assert.equal(status.message, errorMessage);
    assert.equal(status.state, 'error');
    assert.equal(mock.writes, 0);

    const retried = await CloudSave.checkAccount(mock.user.uid, async ({ waitFor }) => {
        attempts++;
        await waitFor(() => Promise.resolve());
        return 'CHECK COMPLETE';
    });
    assert.equal(retried, true);
    assert.equal(attempts, 2);
    assert.equal(status.state, 'ready');
});

test('explicit retry can prompt for a previously interrupted profile setup', async () => {
    reset();
    let prompts = 0;
    const requestGamertag = () => { prompts++; return null; };
    assert.equal(await ensureStudioProfile(mock.user, requestGamertag), null);
    assert.equal(await ensureStudioProfile(mock.user, requestGamertag), null);
    assert.equal(prompts, 1);
    assert.equal(await ensureStudioProfile(mock.user, requestGamertag, { retry: true }), null);
    assert.equal(prompts, 2);
});

test('a hung check times out and its late result cannot mark the account ready', async (t) => {
    reset();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let resolveCheck;
    const pending = CloudSave.checkAccount(mock.user.uid, async ({ waitFor }) => {
        await waitFor(() => new Promise((resolve) => { resolveCheck = resolve; }));
        return 'CHECK COMPLETE';
    });
    await Promise.resolve();
    t.mock.timers.tick(15_000);
    assert.equal(await pending, false);
    assert.equal(status.state, 'timeout');
    assert.match(status.message, /timed out/i);
    CloudSave.onLocalSave('manual', '{"version":4}');
    assert.equal(status.state, 'timeout');
    resolveCheck();
    await Promise.resolve();
    assert.equal(status.state, 'timeout');
});

test('sign-out invalidates a pending check and resets its state', async () => {
    reset();
    let resolveCheck;
    const pending = CloudSave.checkAccount(mock.user.uid, async ({ waitFor }) => {
        await waitFor(() => new Promise((resolve) => { resolveCheck = resolve; }));
        return 'CHECK COMPLETE';
    });
    await Promise.resolve();
    CloudSave.setCurrentUser(null);
    resolveCheck();
    assert.equal(await pending, false);
    assert.equal(CloudSave.getCheckState(), 'idle');
    CloudSave.onLocalSave('manual', '{"version":4}');
    assert.equal(mock.writes, 0);
});

test('legacy cloud reset requires confirmation and never overwrites a replacement v4 save', async () => {
    reset();
    const legacy = { saveSchemaVersion: 1, payload: '{"version":3}' };
    const current = { saveSchemaVersion: 1, payload: '{"version":4}' };
    mock.document = legacy;
    const check = () => CloudSave.checkAccount(mock.user.uid, ({ waitFor }) =>
        waitFor(() => CloudSave.readCloudSave(mock.user.uid)));
    assert.equal(await check(), false);
    assert.equal(status.state, 'reset_required');
    CloudSave.onLocalSave('manual', current.payload);
    await assert.rejects(CloudSave.resetLegacyCloudSave(mock.user.uid, false), /confirmation/i);
    assert.equal(mock.document, legacy);
    assert.equal(mock.writes, 0);

    mock.document = current;
    assert.equal(await CloudSave.resetLegacyCloudSave(mock.user.uid, true), false);
    assert.equal(status.state, 'error');
    assert.equal(mock.document, current);
    assert.equal(mock.writes, 0);

    mock.document = legacy;
    assert.equal(await check(), false);
    assert.equal(await CloudSave.resetLegacyCloudSave(mock.user.uid, true), true);
    assert.equal(status.state, 'ready');
    assert.equal(JSON.parse(mock.document.payload).version, 4);
    assert.equal(mock.writes, 1);
});

test('a confirmed legacy reset waits for a fresh local save when none exists', async () => {
    reset();
    mock.localSave = null;
    const legacy = { saveSchemaVersion: 1, payload: '{"version":3}' };
    mock.document = legacy;
    await CloudSave.checkAccount(mock.user.uid, ({ waitFor }) =>
        waitFor(() => CloudSave.readCloudSave(mock.user.uid)));
    assert.equal(await CloudSave.resetLegacyCloudSave(mock.user.uid, true), true);
    assert.equal(status.state, 'ready');
    assert.match(status.message, /awaiting fresh local save/i);
    assert.equal(mock.document, legacy);

    CloudSave.onLocalSave('autosave', '{"version":4}');
    await new Promise(setImmediate);
    assert.equal(JSON.parse(mock.document.payload).version, 4);
    assert.equal(mock.writes, 1);
});

test('a deferred reset refuses to replace a cloud save that has become v4', async () => {
    reset();
    mock.localSave = null;
    mock.document = { saveSchemaVersion: 1, payload: '{"version":3}' };
    await CloudSave.checkAccount(mock.user.uid, ({ waitFor }) =>
        waitFor(() => CloudSave.readCloudSave(mock.user.uid)));
    await CloudSave.resetLegacyCloudSave(mock.user.uid, true);

    const current = { saveSchemaVersion: 1, payload: '{"version":4}' };
    mock.document = current;
    CloudSave.onLocalSave('manual', '{"version":4}');
    await new Promise(setImmediate);
    assert.equal(mock.document, current);
    assert.equal(mock.writes, 0);
    assert.equal(status.state, 'error');
});
