import { getFirebaseAuth, getFirebaseDatabase } from '../firebase.js';
import { ActiveSave } from './save.js';

const CLOUD_SAVE_SCHEMA_VERSION = 1;
const MAX_PAYLOAD_LENGTH = 180_000;
const MAX_PAYLOAD_BYTES = 180_000;
const DIRTY_FLUSH_DELAY_MS = 120_000;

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
let cloudReadyUid = null;
let dirtyFlushTimer = null;
let statusHandler = null;
let restoringCloudSave = false;

function reportStatus(message, isError = false) {
  if (typeof statusHandler === 'function') {
    statusHandler(message, isError);
  } else if (isError) {
    console.error(`[REGOLITH CLOUD] ${message}`);
  }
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
    throw new Error('Cloud save is invalid or incompatible with this game version.');
  }
  return payload;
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

async function writeCloudSave(uid, payload) {
  if (!currentUser || currentUser.uid !== uid) {
    throw new Error('Cloud save cancelled because the signed-in account changed.');
  }
  const auth = await getFirebaseAuth();
  const db = await getFirebaseDatabase();
  const firestoreSdk = await import('firebase/firestore');
  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    throw new Error('Cloud save cancelled because authentication is no longer active.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Cloud save unavailable while offline; the local save is safe on this device.');
  }
  const validPayload = validatePayload(payload);
  await firestoreSdk.setDoc(firestoreSdk.doc(db, 'regolith_saves', uid), {
    saveSchemaVersion: CLOUD_SAVE_SCHEMA_VERSION,
    payload: validPayload,
    updatedAt: firestoreSdk.serverTimestamp(),
  });
  reportStatus('CLOUD SAVE COMPLETE');
}

function uploadWithStatus(uid, payload) {
  void writeCloudSave(uid, payload).catch((error) => {
    reportStatus(`Cloud save failed: ${error.message || String(error)}`, true);
  });
}

function clearDirtyFlush() {
  if (dirtyFlushTimer !== null) {
    clearTimeout(dirtyFlushTimer);
    dirtyFlushTimer = null;
  }
}

export const CloudSave = {
  setStatusHandler(handler) {
    statusHandler = handler;
  },

  setCurrentUser(user) {
    if (!user || !currentUser || currentUser.uid !== user.uid) {
      clearDirtyFlush();
      cloudReadyUid = null;
    }
    currentUser = user;
  },

  setReady(uid) {
    if (currentUser && currentUser.uid === uid) cloudReadyUid = uid;
  },

  onLocalSave(reason, serializedPayload) {
    if (restoringCloudSave || !currentUser || !serializedPayload) return;
    if (cloudReadyUid !== currentUser.uid) {
      reportStatus('LOCAL SAVE · CLOUD ACCOUNT CHECK IN PROGRESS');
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
      if (!currentUser || currentUser.uid !== scheduledUid) return;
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
    if (
      !Number.isInteger(data.saveSchemaVersion) ||
      data.saveSchemaVersion < 1 ||
      data.saveSchemaVersion > CLOUD_SAVE_SCHEMA_VERSION
    ) {
      throw new Error(
        `Cloud save schema ${data.saveSchemaVersion} is not supported by this game version.`
      );
    }
    const payload = validatePayload(data.payload);
    return {
      saveSchemaVersion: data.saveSchemaVersion,
      payload,
      updatedAt: data.updatedAt || null,
    };
  },

  async uploadLocalSave(uid) {
    const localSave = ActiveSave.load();
    if (!localSave) throw new Error('There is no valid local save to upload.');
    await writeCloudSave(uid, JSON.stringify(localSave));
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
