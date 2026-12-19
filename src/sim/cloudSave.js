import { getFirebaseAuth, getFirebaseDatabase } from '../firebase.js';
import { ActiveSave } from './save.js';

const CLOUD_SAVE_SCHEMA_VERSION = 1;
const MAX_PAYLOAD_LENGTH = 180_000;
const MAX_PAYLOAD_BYTES = 180_000;
const DIRTY_FLUSH_DELAY_MS = 120_000;
const CLOUD_CHECK_TIMEOUT_MS = 15_000;

const DIRTY_SAVE_REASONS = new Set([
  'phase',
  'beacon',
  'build',
  'road',
  'demolish',
  'site-prep-start',
  'site-prep',
  'crater-grade-start',
  'crater-graded',
  'pod-unpacked',
  'repair',
  'memo-read',
  'survey',
  'pod-dispatch',
  'safemode',
  'mtv-fueled',
  'cargo-craft',
  'rover-upgrade',
]);

let currentUser = null;
let checkState = 'idle';
let checkGeneration = 0;
let legacyResetAuthorized = false;
let replacementInFlight = null;
let dirtyFlushTimer = null;
let statusHandler = null;
let restoringCloudSave = false;

function reportStatus(message, isError = false) {
  if (typeof statusHandler === 'function') {
    statusHandler(message, isError, checkState);
  } else if (isError) {
    console.error(`[REGOLITH CLOUD] ${message}`);
  }
}

function cloudError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function logCloudError(error) {
  console.warn('[REGOLITH CLOUD]', error?.code || 'unknown', errorMessage(error));
}

function errorMessage(error) {
  return String(error?.message || error)
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/((?:access|refresh|id|oauth|auth)?_?token["']?\s*[:=]\s*["']?)[^\s,;"']+/gi, '$1[redacted]');
}

function setCheckState(state, message, isError = false) {
  checkState = state;
  reportStatus(message, isError);
}

function validatePayload(payload) {
  if (typeof payload !== 'string') {
    throw new Error('Cloud save payload must be JSON text.');
  }
  if (payload.length > MAX_PAYLOAD_LENGTH) {
    throw new Error('Cloud save exceeds the 180,000-character safety limit.');
  }
  const byteLength = new TextEncoder().encode(payload).byteLength;
  if (byteLength > MAX_PAYLOAD_BYTES) {
    throw new Error('Cloud save exceeds the 180,000-byte safety limit.');
  }
  if (!ActiveSave.importJSON(payload, { loadNow: false })) {
    if (ActiveSave.getLastSaveStatus() === 'reset_required') {
      throw cloudError('cloud/reset-required', 'The cloud colony is from an older save version.');
    }
    throw new Error('Cloud save is invalid or incompatible with this game version.');
  }
  return payload;
}

function validateCloudSchema(data) {
  if (
    !Number.isInteger(data.saveSchemaVersion) ||
    data.saveSchemaVersion < 1 ||
    data.saveSchemaVersion > CLOUD_SAVE_SCHEMA_VERSION
  ) {
    throw new Error(
      `Cloud save schema ${data.saveSchemaVersion} is not supported by this game version.`
    );
  }
}

function isImmediateSaveReason(reason) {
  return (
    reason === 'manual' ||
    reason === 'launch' ||
    reason === 'mtv-launched' ||
    reason.startsWith('milestone-') ||
    reason.startsWith('expand-perimeter-t')
  );
}

function isDirtySaveReason(reason) {
  return DIRTY_SAVE_REASONS.has(reason) || reason.startsWith('mtv-stage-');
}

async function writeCloudSave(uid, payload, isCurrent = () => true) {
  if (!currentUser || currentUser.uid !== uid) {
    throw new Error('Cloud save cancelled because the signed-in account changed.');
  }
  const auth = await getFirebaseAuth();
  const db = await getFirebaseDatabase();
  const firestoreSdk = await import('firebase/firestore');
  if (!currentUser || currentUser.uid !== uid || !isCurrent() ||
      !auth.currentUser || auth.currentUser.uid !== uid) {
    throw new Error('Cloud save cancelled because authentication is no longer active.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Cloud save unavailable while offline; the local save is safe on this device.');
  }
  const validPayload = validatePayload(payload);
  const ref = firestoreSdk.doc(db, 'regolith_saves', uid);
  const data = {
    saveSchemaVersion: CLOUD_SAVE_SCHEMA_VERSION,
    payload: validPayload,
    updatedAt: firestoreSdk.serverTimestamp(),
  };
  if (legacyResetAuthorized) {
    await firestoreSdk.runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!currentUser || currentUser.uid !== uid || !isCurrent() ||
          !auth.currentUser || auth.currentUser.uid !== uid) {
        throw cloudError('cloud/cancelled', 'Cloud reset cancelled.');
      }
      if (!snapshot.exists()) throw new Error('The cloud save no longer exists. Retry the check.');
      const existing = snapshot.data();
      validateCloudSchema(existing);
      try {
        validatePayload(existing.payload);
      } catch (error) {
        if (error.code !== 'cloud/reset-required') throw error;
        transaction.set(ref, data);
        return;
      }
      throw new Error('The cloud save is no longer an older version. Retry the check.');
    });
    if (currentUser && currentUser.uid === uid && isCurrent()) {
      legacyResetAuthorized = false;
    }
  } else {
    await firestoreSdk.setDoc(ref, data);
  }
  if (currentUser && currentUser.uid === uid && isCurrent()) {
    reportStatus('CLOUD SAVE COMPLETE');
  }
}

function uploadWithStatus(uid, payload) {
  const generation = checkGeneration;
  const isCurrent = () => checkGeneration === generation && checkState === 'ready';
  const replacement = legacyResetAuthorized ? Symbol('cloud-reset') : null;
  if (replacement && replacementInFlight) return;
  if (replacement) replacementInFlight = replacement;
  void writeCloudSave(uid, payload, isCurrent).catch((error) => {
    logCloudError(error);
    if (currentUser && currentUser.uid === uid && isCurrent()) {
      setCheckState('error', `Cloud save failed: ${errorMessage(error)}`, true);
    }
  }).finally(() => {
    if (replacementInFlight === replacement) replacementInFlight = null;
  });
}

function clearDirtyFlush() {
  if (dirtyFlushTimer !== null) {
    clearTimeout(dirtyFlushTimer);
    dirtyFlushTimer = null;
  }
}

export const CloudSave = {
  logError: logCloudError,
  errorMessage,

  setStatusHandler(handler) {
    statusHandler = handler;
  },

  setCurrentUser(user) {
    if (!user || !currentUser || currentUser.uid !== user.uid) {
      clearDirtyFlush();
      checkGeneration++;
      checkState = 'idle';
      legacyResetAuthorized = false;
      replacementInFlight = null;
    }
    currentUser = user;
  },

  getCheckState() {
    return checkState;
  },

  async checkAccount(uid, check) {
    if (!currentUser || currentUser.uid !== uid) return false;
    clearDirtyFlush();
    legacyResetAuthorized = false;
    replacementInFlight = null;
    const generation = ++checkGeneration;
    setCheckState('checking', 'LOCAL SAVE · CLOUD ACCOUNT CHECK IN PROGRESS');
    const isCurrent = () =>
      checkGeneration === generation && currentUser && currentUser.uid === uid &&
      checkState === 'checking';
    const waitFor = async (operation) => {
      if (!isCurrent()) throw cloudError('cloud/cancelled', 'Cloud check cancelled.');
      let timer;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => {
            if (!isCurrent()) throw cloudError('cloud/cancelled', 'Cloud check cancelled.');
            return operation();
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(cloudError(
              'cloud/timeout',
              'Cloud account check timed out. Your local save is safe; retry when ready.'
            )), CLOUD_CHECK_TIMEOUT_MS);
          }),
        ]);
        if (!isCurrent()) throw cloudError('cloud/cancelled', 'Cloud check cancelled.');
        return result;
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      const message = await check({ isCurrent, waitFor });
      if (!isCurrent()) return false;
      setCheckState('ready', message || 'CLOUD ACCOUNT READY');
      return true;
    } catch (error) {
      if (!isCurrent()) {
        if (error?.code !== 'cloud/cancelled') logCloudError(error);
        return false;
      }
      logCloudError(error);
      if (error?.code === 'cloud/reset-required') {
        setCheckState(
          'reset_required',
          'OLDER CLOUD COLONY · CONFIRM RESET TO START FRESH',
          true
        );
      } else if (error?.code === 'cloud/timeout') {
        setCheckState('timeout', error.message, true);
      } else {
        setCheckState('error', `CLOUD ERROR: ${errorMessage(error)}`, true);
      }
      return false;
    }
  },

  onLocalSave(reason, serializedPayload) {
    if (restoringCloudSave || !currentUser || !serializedPayload) return;
    if (checkState === 'checking') {
      reportStatus('LOCAL SAVE · CLOUD ACCOUNT CHECK IN PROGRESS');
      return;
    }
    if (checkState !== 'ready') return;

    if (legacyResetAuthorized) {
      uploadWithStatus(currentUser.uid, serializedPayload);
      return;
    }
    if (isImmediateSaveReason(reason)) {
      uploadWithStatus(currentUser.uid, serializedPayload);
      return;
    }
    if (!isDirtySaveReason(reason)) return;

    clearDirtyFlush();
    const scheduledUid = currentUser.uid;
    dirtyFlushTimer = setTimeout(() => {
      dirtyFlushTimer = null;
      if (!currentUser || currentUser.uid !== scheduledUid || checkState !== 'ready') return;
      const latestSave = ActiveSave.load();
      if (!latestSave) {
        reportStatus('Cloud sync skipped: no valid local save is available.', true);
        return;
      }
      uploadWithStatus(scheduledUid, JSON.stringify(latestSave));
    }, DIRTY_FLUSH_DELAY_MS);
    reportStatus('LOCAL SAVE · CLOUD SYNC QUEUED');
  },

  async readCloudSave(uid) {
    const auth = await getFirebaseAuth();
    const db = await getFirebaseDatabase();
    const firestoreSdk = await import('firebase/firestore');
    if (!auth.currentUser || auth.currentUser.uid !== uid) {
      throw new Error('Cloud save read requires the matching signed-in account.');
    }
    const snapshot = await firestoreSdk.getDoc(
      firestoreSdk.doc(db, 'regolith_saves', uid)
    );
    if (!snapshot.exists()) return null;

    const data = snapshot.data();
    validateCloudSchema(data);
    const payload = validatePayload(data.payload);
    return {
      saveSchemaVersion: data.saveSchemaVersion,
      payload,
      updatedAt: data.updatedAt || null,
    };
  },

  async uploadLocalSave(uid, isCurrent) {
    const localSave = ActiveSave.load();
    if (!localSave) throw new Error('There is no valid local save to upload.');
    await writeCloudSave(uid, JSON.stringify(localSave), isCurrent);
  },

  async resetLegacyCloudSave(uid, confirmed) {
    if (confirmed !== true) throw new Error('Cloud reset requires explicit confirmation.');
    if (!currentUser || currentUser.uid !== uid || checkState !== 'reset_required') {
      throw new Error('No legacy cloud save is awaiting reset for this account.');
    }
    return this.checkAccount(uid, async ({ isCurrent, waitFor }) => {
      legacyResetAuthorized = true;
      const localSave = ActiveSave.load();
      if (!localSave) return 'CLOUD RESET CONFIRMED · AWAITING FRESH LOCAL SAVE';
      await waitFor(() => writeCloudSave(uid, JSON.stringify(localSave), isCurrent));
      return 'OLDER CLOUD SAVE REPLACED · CLOUD ACCOUNT READY';
    });
  },

  restoreCloudSave(cloudSave) {
    if (!cloudSave || typeof cloudSave.payload !== 'string') {
      throw new Error('The selected cloud save is not valid.');
    }
    clearDirtyFlush();
    restoringCloudSave = true;
    try {
      if (!ActiveSave.importJSON(cloudSave.payload, { label: 'Cloud Restore' })) {
        throw new Error('Cloud save could not be restored to this game version.');
      }
      reportStatus('CLOUD SAVE RESTORED TO THIS DEVICE');
    } finally {
      restoringCloudSave = false;
    }
  },
};
