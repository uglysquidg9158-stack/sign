import 'react-native-url-polyfill/auto';
import 'expo-sqlite/localStorage/install';
import { createClient } from '@supabase/supabase-js';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!url || !key) {
  throw new Error('Supabase configuration missing. Copy .env.example to .env.');
}

// A stalled request must not leave the sign-in screen spinning indefinitely.
// Supabase uses this fetch for Auth and database requests.
const REQUEST_TIMEOUT_MS = 8_000;

const fetchWithTimeout: typeof fetch = async (input, init) => {
  // Every REST table in this app is private. Supabase falls back to the
  // publishable/anon key when its persisted user session is missing. Block
  // that fallback here instead of sending an anonymous query that Postgres
  // correctly rejects with 42501 (permission denied).
  const requestUrl = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;
  const inputHeaders = typeof input === 'string' || input instanceof URL ? undefined : input.headers;
  if (requestUrl.includes('/rest/v1/')) {
    // Merge both sources: fetch(Request, init) can carry the bearer token on
    // the Request while init adds headers such as Prefer or Content-Type.
    const requestHeaders = new Headers(inputHeaders);
    new Headers(init?.headers).forEach((value, name) => requestHeaders.set(name, value));
    const authorization = requestHeaders.get('Authorization');
    const bearerToken = authorization?.replace(/^Bearer\\s+/i, '').trim();
    if (!bearerToken || bearerToken === key) {
      throw new Error('A valid signed-in Supabase session is required before accessing private account and activity data.');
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
    storage: localStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
