const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

const requiredConfigKeys = [
  'apiKey',
  'authDomain',
  'projectId',
  'storageBucket',
  'messagingSenderId',
  'appId',
];

let appPromise = null;

export async function getFirebaseApp() {
  const missingKeys = requiredConfigKeys.filter((key) => !firebaseConfig[key]);
  if (missingKeys.length > 0) {
    throw new Error(
      `Cloud services are not configured. Missing VITE_FIREBASE_${missingKeys
        .map((key) => key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase())
        .join(', VITE_FIREBASE_')}.`
    );
  }

  if (!appPromise) {
    appPromise = import('firebase/app')
      .then((appSdk) => {
        const app =
          appSdk.getApps().find((existingApp) => existingApp.name === '[DEFAULT]') ||
          appSdk.initializeApp(firebaseConfig);
        return app;
      })
      .catch((error) => {
        appPromise = null;
        throw error;
      });
  }
  return appPromise;
}

export async function getFirebaseAuth() {
  const app = await getFirebaseApp();
  const authSdk = await import('firebase/auth');
  return authSdk.getAuth(app);
}

export async function getFirebaseDatabase() {
  const app = await getFirebaseApp();
  const firestoreSdk = await import('firebase/firestore');
  return firestoreSdk.getFirestore(app);
}
