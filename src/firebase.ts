import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfigJson from '../firebase-applet-config.json';

/**
 * Firebase web configuration.
 *
 * These values are PUBLIC client configuration (not secrets) and are
 * intentionally bundled. Real access control lives in Firebase Console +
 * firestore.rules (owner-scoped, auth-required).
 *
 * Defense in depth: every field may be overridden at build time via
 * VITE_FIREBASE_* environment variables; the committed JSON is the
 * fallback. Never place Gemini keys, backend secrets, session secrets,
 * or local security tokens in frontend-accessible configuration.
 *
 * Firebase Console settings that MUST be verified (cannot be set from
 * this repository):
 * - Authentication > Settings > Authorized domains: only intended origins
 *   (localhost for desktop dev plus any production origin — nothing else).
 * - Authentication > Sign-in method: Google provider enabled, others off
 *   unless explicitly required.
 * - App Check: enforced for Auth/Firestore so the public web key cannot
 *   be abused from unauthorized clients.
 * - Firestore Rules: the committed firestore.rules deployed (owner-scoped).
 */
const buildEnv: Record<string, string | undefined> =
  (import.meta as any)?.env || {};

function configured(name: string, fallback: string): string {
  const value = buildEnv[name];
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

export const firebaseConfig = {
  projectId: configured('VITE_FIREBASE_PROJECT_ID', firebaseConfigJson.projectId),
  appId: configured('VITE_FIREBASE_APP_ID', firebaseConfigJson.appId),
  apiKey: configured('VITE_FIREBASE_API_KEY', firebaseConfigJson.apiKey),
  authDomain: configured('VITE_FIREBASE_AUTH_DOMAIN', firebaseConfigJson.authDomain),
  storageBucket: configured('VITE_FIREBASE_STORAGE_BUCKET', firebaseConfigJson.storageBucket),
  messagingSenderId: configured('VITE_FIREBASE_MESSAGING_SENDER_ID', firebaseConfigJson.messagingSenderId),
  measurementId: configured('VITE_FIREBASE_MEASUREMENT_ID', firebaseConfigJson.measurementId || ''),
  firestoreDatabaseId: configured('VITE_FIREBASE_FIRESTORE_DB', firebaseConfigJson.firestoreDatabaseId),
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function formatAuthError(error: any): string {
  if (!error) return 'An unknown authentication error occurred.';
  const code = error.code || '';
  switch (code) {
    case 'auth/popup-blocked':
      return 'The sign-in popup was blocked by your browser. Please allow popups for this site or open the application in a new browser window/tab.';
    case 'auth/popup-closed-by-user':
      return 'Sign-in cancelled: The authentication popup was closed before completing.';
    case 'auth/cancelled-popup-request':
      return 'Another authentication request is already in progress.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for Firebase Authentication. Please add the current domain to Authorized Domains in Firebase Console > Authentication > Settings.';
    case 'auth/operation-not-allowed':
      return 'Google Sign-In is not enabled. Please enable the Google provider in Firebase Console > Authentication > Sign-in method.';
    case 'auth/network-request-failed':
      return 'Network connection error during authentication. Please check your internet connection.';
    case 'auth/invalid-api-key':
      return 'Invalid Firebase API Key configured.';
    case 'auth/user-disabled':
      return 'This user account has been disabled.';
    default:
      return error.message || 'Failed to authenticate with Google. Please try again.';
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string;
    email?: string | null;
    emailVerified?: boolean;
    isAnonymous?: boolean;
    tenantId?: string | null;
    providerInfo?: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
