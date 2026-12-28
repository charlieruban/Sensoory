/**
 * Tree-shaken local Firebase 11.6.1 ESM bundle entrypoint for Sensoory.
 * Re-exports only the exact modular APIs used by app.js.
 */
export {
  initializeApp,
  deleteApp
} from 'firebase/app';

export {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  signInAnonymously,
  signInWithCustomToken,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  updateProfile
} from 'firebase/auth';

export {
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  getFirestore,
  terminate,
  clearIndexedDbPersistence,
  waitForPendingWrites,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  collection,
  getDocs
} from 'firebase/firestore';
