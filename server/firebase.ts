// Optional Firebase Admin (Firestore) initialisation.
// Returns null when no credentials are configured so PeerDrop can run with the in-memory store.
import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, cert, getApps, applicationDefault, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export function initFirestore(): Firestore | null {
  const saPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();
  const useAdc = !saPath && !!process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!saPath && !useAdc) return null;

  let app: App;
  if (getApps().length) {
    app = getApps()[0]!;
  } else if (saPath) {
    const full = path.resolve(process.cwd(), saPath);
    if (!fs.existsSync(full)) {
      console.error(`[firebase] FIREBASE_SERVICE_ACCOUNT_PATH points to a missing file; using memory store.`);
      return null;
    }
    const account = JSON.parse(fs.readFileSync(full, 'utf8'));
    app = initializeApp({ credential: cert(account) });
  } else {
    app = initializeApp({ credential: applicationDefault() });
  }
  const db = getFirestore(app);
  db.settings({ ignoreUndefinedProperties: true });
  return db;
}
