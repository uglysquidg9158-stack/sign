import 'react-native-url-polyfill/auto';
import 'expo-sqlite/localStorage/install';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { createClient } from '@supabase/supabase-js';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!url || !key) {
  throw new Error('Supabase configuration missing. Copy .env.example to .env.');
}

// SecureStore has a per-value size limit. Store the native session in small
// chunks and publish the manifest last, so an interrupted write never replaces
// the last complete session. The previous generation is retained until the
// next successful write.
const CHUNK_SIZE = 400;
type Manifest = { version: 1; generation: 'a' | 'b'; chunks: number };

let storageQueue: Promise<void> = Promise.resolve();

function serializeStorage<T>(operation: () => Promise<T>): Promise<T> {
  const result = storageQueue.then(operation, operation);
  storageQueue = result.then(() => undefined, () => undefined);
  return result;
}

function parseManifest(raw: string | null): Manifest | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<Manifest>;
    if (
      value.version === 1 &&
      (value.generation === 'a' || value.generation === 'b') &&
      Number.isInteger(value.chunks) &&
      Number(value.chunks) > 0 &&
      Number(value.chunks) <= 1000
    ) {
      return value as Manifest;
    }
  } catch {
    // A malformed manifest is not a valid session.
  }
  return null;
}

async function clearGeneration(key: string, generation: 'a' | 'b') {
  const countValue = await SecureStore.getItemAsync(`${key}.${generation}.count`);
  const count = Math.min(1000, Math.max(0, Number.parseInt(countValue || '0', 10) || 0));
  for (let index = 0; index < count; index += 1) {
    await SecureStore.deleteItemAsync(`${key}.${generation}.${index}`);
  }
  await SecureStore.deleteItemAsync(`${key}.${generation}.count`);
}

async function writeSecureValue(key: string, value: string) {
  const manifestKey = `${key}.manifest`;
  const current = parseManifest(await SecureStore.getItemAsync(manifestKey));
  const generation: 'a' | 'b' = current?.generation === 'a' ? 'b' : 'a';

  await clearGeneration(key, generation);

  const chunks: string[] = [];
  for (let offset = 0; offset < value.length; offset += CHUNK_SIZE) {
    chunks.push(value.slice(offset, offset + CHUNK_SIZE));
  }
  if (chunks.length === 0) chunks.push('');

  for (let index = 0; index < chunks.length; index += 1) {
    await SecureStore.setItemAsync(`${key}.${generation}.${index}`, chunks[index]);
  }
  await SecureStore.setItemAsync(`${key}.${generation}.count`, String(chunks.length));

  // Commit point: readers use the new generation only after all chunks exist.
  await SecureStore.setItemAsync(
    manifestKey,
    JSON.stringify({ version: 1, generation, chunks: chunks.length } satisfies Manifest)
  );
  await SecureStore.deleteItemAsync(key);
}

const secureSessionStorage = {
  getItem(key: string): Promise<string | null> {
    return serializeStorage(async () => {
      const manifest = parseManifest(await SecureStore.getItemAsync(`${key}.manifest`));
      if (manifest) {
        const chunks: string[] = [];
        for (let index = 0; index < manifest.chunks; index += 1) {
          const chunk = await SecureStore.getItemAsync(`${key}.${manifest.generation}.${index}`);
          if (chunk === null) {
            console.warn('[auth-storage] Stored session is incomplete; refusing to use a partial token.');
            return null;
          }
          chunks.push(chunk);
        }
        return chunks.join('');
      }

      // Read sessions written by the earlier SecureStore adapter, if present.
      const legacySecureValue = await SecureStore.getItemAsync(key);
      if (legacySecureValue !== null) return legacySecureValue;

      // One-time migration from the previous SQLite-backed localStorage adapter.
      const legacyLocalValue = localStorage.getItem(key);
      if (legacyLocalValue !== null) {
        await writeSecureValue(key, legacyLocalValue);
        localStorage.removeItem(key);
        console.info('[auth-storage] Migrated the existing Supabase session to SecureStore.');
        return legacyLocalValue;
      }
      return null;
    });
  },

  setItem(key: string, value: string): Promise<void> {
    return serializeStorage(() => writeSecureValue(key, value));
  },

  removeItem(key: string): Promise<void> {
    return serializeStorage(async () => {
      // Remove the pointer first. A crash during cleanup must not expose a
      // partially deleted generation as a valid session.
      await SecureStore.deleteItemAsync(`${key}.manifest`);
      await clearGeneration(key, 'a');
      await clearGeneration(key, 'b');
      await SecureStore.deleteItemAsync(key);
      localStorage.removeItem(key);
    });
  },
};

const authStorage = Platform.OS === 'web' ? localStorage : secureSessionStorage;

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
    const bearerToken = authorization?.replace(/^Bearer\\s+/i, '').trim();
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
  },
});
