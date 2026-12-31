import { get, getDatabase, off, onValue, ref, remove, set, update } from 'firebase/database';
import { firebaseApp } from './config.js';

const db = getDatabase(firebaseApp);
const listeners = new Map();
const flushes = new Map();

function cacheKey(uid) {
  return `wordnest_cache_v1_${uid}`;
}

function outboxKey(uid) {
  return `wordnest_outbox_v1_${uid}`;
}

function readStored(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function readCache(uid) {
  return readStored(cacheKey(uid), null);
}

function readOutbox(uid) {
  return readStored(outboxKey(uid), []);
}

function writeCache(uid, value) {
  try {
    localStorage.setItem(cacheKey(uid), JSON.stringify(value));
  } catch (error) {
    console.warn('Could not persist the local vocabulary cache.', error);
  }
}

function writeOutbox(uid, operations) {
  try {
    localStorage.setItem(outboxKey(uid), JSON.stringify(operations));
  } catch (error) {
    console.warn('Could not persist offline changes.', error);
  }
}

function cloneValue(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function setAtPath(root, path, value) {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return cloneValue(value);
  let target = root;
  for (const part of parts.slice(0, -1)) {
    if (!target[part] || typeof target[part] !== 'object') target[part] = {};
    target = target[part];
  }
  target[parts[parts.length - 1]] = cloneValue(value);
  return root;
}

function removeAtPath(root, path) {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return null;
  let target = root;
  for (const part of parts.slice(0, -1)) {
    if (!target || typeof target !== 'object') return root;
    target = target[part];
  }
  if (target && typeof target === 'object') delete target[parts[parts.length - 1]];
  return root;
}

function applyOperation(snapshot, operation) {
  let next = snapshot && typeof snapshot === 'object' ? cloneValue(snapshot) : {};
  if (operation.type === 'set') return setAtPath(next, operation.path, operation.value);
  if (operation.type === 'remove') return removeAtPath(next, operation.path);
  if (operation.type === 'update') {
    Object.entries(operation.value).forEach(([path, value]) => {
      next = setAtPath(next, [operation.path, path].filter(Boolean).join('/'), value);
    });
  }
  return next;
}

function projectedSnapshot(uid, snapshot = readCache(uid)) {
  return readOutbox(uid).reduce(applyOperation, snapshot);
}

function emitSyncStatus(uid) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('wordnest-sync-status', {
    detail: { pending: readOutbox(uid).length, online: navigator.onLine }
  }));
}

function publish(uid, snapshot) {
  for (const callback of listeners.get(uid) || []) callback(snapshot, { source: 'local' });
}

async function performRemoteOperation(uid, operation) {
  const target = userChildRef(uid, operation.path);
  if (operation.type === 'set') return set(target, operation.value);
  if (operation.type === 'remove') return remove(target);
  return update(target, operation.value);
}

function flushPending(uid) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return Promise.resolve();
  if (flushes.has(uid)) return flushes.get(uid);

  const flush = (async () => {
    while (true) {
      const operations = readOutbox(uid);
      const operation = operations[0];
      if (!operation) break;
      try {
        await performRemoteOperation(uid, operation);
      } catch {
        break;
      }
      writeOutbox(uid, readOutbox(uid).filter(item => item.id !== operation.id));
      emitSyncStatus(uid);
    }
  })().finally(() => flushes.delete(uid));

  flushes.set(uid, flush);
  return flush;
}

function queueOperation(uid, type, path, value) {
  const operation = { id: `${Date.now()}_${Math.random().toString(36).slice(2)}`, type, path, value };
  const pending = [...readOutbox(uid), operation];
  writeOutbox(uid, pending);
  const next = applyOperation(readCache(uid), operation);
  writeCache(uid, next);
  publish(uid, projectedSnapshot(uid, next));
  emitSyncStatus(uid);
  void flushPending(uid);
}

export function userRef(uid) {
  return ref(db, `users/${uid}`);
}

export function userChildRef(uid, childPath) {
  return ref(db, `users/${uid}/${childPath}`);
}

export async function getUserOnce(uid) {
  const cached = readCache(uid);
  if (typeof navigator !== 'undefined' && !navigator.onLine) return projectedSnapshot(uid, cached);
  try {
    const snapshot = await get(userRef(uid));
    const remote = snapshot.exists() ? snapshot.val() : null;
    const projected = projectedSnapshot(uid, remote);
    writeCache(uid, projected);
    return projected;
  } catch (error) {
    if (cached !== null) return projectedSnapshot(uid, cached);
    throw error;
  }
}

export function listenToUser(uid, callback, onError) {
  if (!listeners.has(uid)) listeners.set(uid, new Set());
  listeners.get(uid).add(callback);
  const cached = readCache(uid);
  if (cached !== null) {
    callback(projectedSnapshot(uid, cached), {
      source: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline-cache' : 'cache'
    });
  }
  const unsubscribe = onValue(
    userRef(uid),
    snapshot => {
      const projected = projectedSnapshot(uid, snapshot.val());
      writeCache(uid, projected);
      callback(projected, { source: 'remote' });
      void flushPending(uid);
    },
    error => {
      if (onError) onError(error);
      else console.error('Realtime database listener failed.', error);
    }
  );
  emitSyncStatus(uid);
  return () => {
    unsubscribe();
    const callbacks = listeners.get(uid);
    callbacks?.delete(callback);
    if (!callbacks?.size) listeners.delete(uid);
  };
}

export function stopListeningToUser(uid) {
  off(userRef(uid));
  listeners.delete(uid);
}

export const setUserChild = (uid, childPath, value) => {
  queueOperation(uid, 'set', childPath, value);
  return Promise.resolve();
};
export const updateUserChild = (uid, childPath, value) => {
  queueOperation(uid, 'update', childPath, value);
  return Promise.resolve();
};
export const removeUserChild = (uid, childPath) => {
  queueOperation(uid, 'remove', childPath, null);
  return Promise.resolve();
};

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    for (const uid of listeners.keys()) void flushPending(uid);
  });
}