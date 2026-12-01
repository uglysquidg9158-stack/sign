import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import type { Account } from './account';

const PBKDF2_ITERATIONS = 310_000;
const MAX_OFFLINE_AGE_MS = 30 * 24 * 60 * 60 * 1000;

type OfflineCredential = {
  salt: string;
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

async function deriveVerifier(password: string, salt: Uint8Array): Promise<Uint8Array> {
  return pbkdf2Async(sha256, utf8ToBytes(password), salt, {
    c: PBKDF2_ITERATIONS,
    dkLen: 32,
    asyncTick: 25,
  });
}

export async function saveOfflineLogin(
  email: string,
  password: string,
  account: Account
): Promise<void> {
  const salt = await Crypto.getRandomBytesAsync(16);
  const verifier = await deriveVerifier(password, salt);
  const record: OfflineCredential = {
    salt: bytesToHex(salt),
    verifier: bytesToHex(verifier),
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
      !record.salt ||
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
    const expected = hexToBytes(record.verifier);
    const actual = await deriveVerifier(password, hexToBytes(record.salt));
    if (expected.length !== actual.length) return null;

    // Compare every byte so the first mismatching byte does not end the check.
    let difference = 0;
    for (let index = 0; index < expected.length; index += 1) {
      difference |= expected[index] ^ actual[index];
    }
    return difference === 0 ? record.account : null;
  } catch {
    return null;
  }
}
