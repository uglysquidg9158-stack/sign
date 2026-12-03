import 'react-native-url-polyfill/auto';
import 'expo-sqlite/localStorage/install';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { createClient } from '@supabase/supabase-js';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!url || !key) {
  throw new Error('Supabase configuration missing. Copy .env.example to .env.');
}

// Native Supabase sessions are stored in AsyncStorage, following the current
// Supabase React Native guide. The SecureStore code below exists only to migrate
// sessions written by earlier versions of this app.
const LEGACY_CHUNK_SIZE = 400;
type LegacyManifest = { version: 1; generation: 'a' | 'b'; chunks: number };

let storageQueue: Promise<void> = Promise.resolve();

function serializeStorage<T>(operation: () => Promise<T>): Promise<T> {
  const result = storageQueue.then(operation, operation);
  storageQueue = result.then(() => undefined, () => undefined);
  return result;
}

function parseLegacyManifest(raw: string | null): LegacyManifest | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<LegacyManifest>;
    if (
      value.version === 1 &&
      (value.generation === 'a' || value.generation === 'b') &&
      Number.isInteger(value.chunks) &&
      Number(value.chunks) > 0 &&
      Number(value.chunks) <= 1000
    ) {
      return value as LegacyManifest;
    }
  } catch {
    // Ignore invalid legacy metadata and try the previous direct-key format.
  }
  return null;
}

async function clearLegacyGeneration(storageKey: string, generation: 'a' | 'b') {
  const countValue = await SecureStore.getItemAsync(`${storageKey}.${generation}.count`);
  const count = Math.min(1000, Math.max(0, Number.parseInt(countValue || '0', 10) || 0));
  for (let index = 0; index < count; index += 1) {
    await SecureStore.deleteItemAsync(`${storageKey}.${generation}.${index}`);
  }
  await SecureStore.deleteItemAsync(`${storageKey}.${generation}.count`);
}

async function readLegacySecureSession(storageKey: string): Promise<string | null> {
  const manifest = parseLegacyManifest(
    await SecureStore.getItemAsync(`${storageKey}.manifest`)
  );

  if (manifest) {
    const chunks: string[] = [];
    for (let index = 0; index < manifest.chunks; index += 1) {
      const chunk = await SecureStore.getItemAsync(
        `${storageKey}.${manifest.generation}.${index}`
      );
      if (chunk === null) {
        console.warn('[auth-storage] Previous SecureStore session is incomplete.');
        return null;
      }
      chunks.push(chunk);
    }
    return chunks.join('');
  }

  return SecureStore.getItemAsync(storageKey);
}

async function removeLegacySession(storageKey: string) {
  await SecureStore.deleteItemAsync(`${storageKey}.manifest`);
  await clearLegacyGeneration(storageKey, 'a');
  await clearLegacyGeneration(storageKey, 'b');
  await SecureStore.deleteItemAsync(storageKey);
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // The native SQLite localStorage polyfill may be unavailable during teardown.
  }
}

const nativeSessionStorage = {
  getItem(storageKey: string): Promise<string | null> {
    return serializeStorage(async () => {
      // AsyncStorage is the single source of truth after migration.
      const currentValue = await AsyncStorage.getItem(storageKey);
      if (currentValue !== null) return currentValue;

      // Migrate the previous SecureStore adapter without discarding the old
      // session until AsyncStorage confirms that the complete value was saved.
      let legacyValue = await readLegacySecureSession(storageKey);
      let legacySource: 'secure' | 'local' | null = legacyValue === null ? null : 'secure';

      if (legacyValue === null) {
        try {
          legacyValue = localStorage.getItem(storageKey);
          if (legacyValue !== null) legacySource = 'local';
        } catch {
          // No localStorage migration source on this runtime.
        }
      }

      if (legacyValue === null) return null;

      await AsyncStorage.setItem(storageKey, legacyValue);
      if (legacySource === 'secure') {
        await removeLegacySession(storageKey);
      } else if (legacySource === 'local') {
        try {
          localStorage.removeItem(storageKey);
        } catch {
          // AsyncStorage now holds the migrated session.
        }
      }
      console.info('[auth-storage] Migrated the existing Supabase session to AsyncStorage.');
      return legacyValue;
    });
  },

  setItem(storageKey: string, value: string): Promise<void> {
    return serializeStorage(async () => {
      await AsyncStorage.setItem(storageKey, value);
      // AsyncStorage is committed first. Legacy cleanup is best-effort and
      // must never invalidate a successfully persisted current session.
      try {
        await removeLegacySession(storageKey);
      } catch (error) {
        console.warn('[auth-storage] Could not clean up the previous session store:', error);
      }
    });
  },

  removeItem(storageKey: string): Promise<void> {
    return serializeStorage(async () => {
      // Remove legacy copies first so a later read cannot resurrect a signed-out
      // session if the app is interrupted between storage operations.
      await removeLegacySession(storageKey);
      await AsyncStorage.removeItem(storageKey);
    });
  },
};

const authStorage = Platform.OS === 'web' ? localStorage : nativeSessionStorage;

// Keep requests bounded. Never send protected table requests with only the
// public API key: these tables require a verified Supabase user session.
const REQUEST_TIMEOUT_MS = 8_000;
const fetchWithTimeout: typeof fetch = async (input, init) => {
  const requestUrl = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;

  if (requestUrl.includes('/rest/v1/')) {
    const requestHeaders = new Headers(
      typeof input === 'string' || input instanceof URL ? undefined : input.headers
    );
    new Headers(init?.headers).forEach((value, name) => requestHeaders.set(name, value));
    const authorization = requestHeaders.get('Authorization');
    const bearerToken = authorization?.replace(/^Bearer\s+/i, '').trim();
    if (!bearerToken || bearerToken === key) {
      throw new Error('A verified Supabase sign-in is required before accessing private account and activity data.');
    }
  }

  const controller = new AbortController();
  const externalSignal = init?.signal;
  const abortFromExternal = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', abortFromExternal, { once: true });

  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', abortFromExternal);
  }
};

export const supabase = createClient(url, key, {
  global: { fetch: fetchWithTimeout },
  auth: {
    storage: authStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
    // Defer Auth initialization until the app confirms backend reachability.
    // This prevents expired-token refresh retries during offline startup.
    skipAutoInitialize: Platform.OS !== 'web',
  },
});
