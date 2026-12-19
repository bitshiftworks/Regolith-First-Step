import { getFirebaseAuth, getFirebaseDatabase } from '../firebase.js';

const GAMERTAG_PATTERN = /^[a-z0-9_. -]{3,24}$/;
const promptedUserIds = new Set();

export function normalizeGamertag(value) {
  const gamertag = String(value || '').trim();
  const gamertagLower = gamertag.toLowerCase();
  if (
    gamertag.length < 3 ||
    gamertag.length > 24 ||
    !GAMERTAG_PATTERN.test(gamertagLower)
  ) {
    throw new Error(
      'Gamertags must be 3-24 characters and use letters, numbers, spaces, dots, underscores, or hyphens.'
    );
  }
  return { gamertag, gamertagLower };
}

export async function watchAuthState(onUser, onError) {
  const auth = await getFirebaseAuth();
  const authSdk = await import('firebase/auth');
  return authSdk.onAuthStateChanged(auth, onUser, onError);
}

export async function signInWithGoogle() {
  const auth = await getFirebaseAuth();
  const authSdk = await import('firebase/auth');
  const provider = new authSdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return authSdk.signInWithPopup(auth, provider);
}

export async function signOutCurrentUser() {
  const auth = await getFirebaseAuth();
  const authSdk = await import('firebase/auth');
  return authSdk.signOut(auth);
}

export async function ensureStudioProfile(user, requestGamertag, { retry = false } = {}) {
  if (!user || !user.uid) {
    throw new Error('A signed-in account is required to create a studio profile.');
  }

  const auth = await getFirebaseAuth();
  if (!auth.currentUser || auth.currentUser.uid !== user.uid) {
    throw new Error('Studio profile setup requires the matching signed-in account.');
  }
  const db = await getFirebaseDatabase();
  const firestoreSdk = await import('firebase/firestore');
  const profileRef = firestoreSdk.doc(db, 'profiles', user.uid);
  const existingProfile = await firestoreSdk.getDoc(profileRef);
  if (existingProfile.exists()) return existingProfile.data();

  if (promptedUserIds.has(user.uid) && !retry) return null;
  promptedUserIds.add(user.uid);

  let input = await requestGamertag(user);
  while (input !== null && input !== undefined && input !== '') {
    let normalized;
    try {
      normalized = normalizeGamertag(input);
    } catch (error) {
      input = await requestGamertag(user, error.message);
      continue;
    }

    const { gamertag, gamertagLower } = normalized;
    const gamertagRef = firestoreSdk.doc(db, 'gamertags', gamertagLower);
    try {
      return await firestoreSdk.runTransaction(db, async (transaction) => {
        const profileSnapshot = await transaction.get(profileRef);
        if (profileSnapshot.exists()) return profileSnapshot.data();

        const gamertagSnapshot = await transaction.get(gamertagRef);
        if (gamertagSnapshot.exists() && gamertagSnapshot.data().uid !== user.uid) {
          const error = new Error('That gamertag is already claimed. Choose another one.');
          error.code = 'gamertag/already-claimed';
          throw error;
        }

        if (!gamertagSnapshot.exists()) {
          transaction.set(gamertagRef, { uid: user.uid });
        }
        const profile = {
          gamertag,
          gamertagLower,
          updatedAt: firestoreSdk.serverTimestamp(),
        };
        transaction.set(profileRef, profile);
        return profile;
      });
    } catch (error) {
      if (error.code !== 'gamertag/already-claimed') throw error;
      input = await requestGamertag(user, error.message);
    }
  }
  return null;
}
