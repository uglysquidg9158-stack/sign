import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import type { Account } from './account';

const MAX_OFFLINE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const ALGORITHM = 'securestore-sha256-v1';

type OfflineCredential = {
  algorithm?: string;
  salt: string;
  pepper?: string;
  verifier: string;
  savedAt: number;
  account: Account;
};

async function storageKey(email: string): Promise<string> {
  const digest = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    email.trim().toLowerCase()
  );
  return `offline_login_${digest.slice(0, 32)}`;
}

// SecureStore is backed by the platform's protected storage. A per-record random
// pepper plus a random salt avoids expensive JavaScript PBKDF2 work on the UI thread.
// The digest itself runs in Expo's native crypto implementation.
async function deriveVerifier(password: string, salt: string, pepper: string): Promise<string> {
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `${pepper}:${salt}:${password}`
  );
}

export async function saveOfflineLogin(
  email: string,
  password: string,
  account: Account
): Promise<void> {
  const salt = bytesToHex(await Crypto.getRandomBytesAsync(16));
  const pepper = bytesToHex(await Crypto.getRandomBytesAsync(32));
  const verifier = await deriveVerifier(password, salt, pepper);
  const record: OfflineCredential = {
    algorithm: ALGORITHM,
    salt,
    pepper,
    verifier,
    savedAt: Date.now(),
    account,
  };

  await SecureStore.setItemAsync(
    await storageKey(email),
    JSON.stringify(record),
    { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }
  );
}

export async function verifyOfflineLogin(
  email: string,
  password: string
): Promise<Account | null> {
  const key = await storageKey(email);
  const stored = await SecureStore.getItemAsync(key);
  if (!stored) return null;

  let record: OfflineCredential;
  try {
    record = JSON.parse(stored) as OfflineCredential;
    if (
      record.algorithm !== ALGORITHM ||
      !record.salt ||
      !record.pepper ||
      !record.verifier ||
      !record.savedAt ||
      !record.account?.id
    ) return null;
  } catch {
    return null;
  }

  if (Date.now() - record.savedAt > MAX_OFFLINE_AGE_MS) {
    await SecureStore.deleteItemAsync(key);
    return null;
  }

  try {
    const actual = await deriveVerifier(password, record.salt, record.pepper);
    // Fixed-length hexadecimal digest comparison; do not stop at the first mismatch.
    if (actual.length !== record.verifier.length) return null;
    let difference = 0;
    for (let index = 0; index < actual.length; index += 1) {
      difference |= actual.charCodeAt(index) ^ record.verifier.charCodeAt(index);
    }
    return difference === 0 ? record.account : null;
  } catch {
    return null;
  }
}
