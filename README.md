# SIGN

Expo Router / React Native app with Supabase authentication and SQLite-backed offline account management.

## Offline account workflow

- The signed-in profile and account list are cached locally in SQLite.
- Account creation, edits, and deletions are applied to the local list immediately when the server cannot be reached.
- Changes are queued by the administrator who made them and replayed in order.
- Deletions remain hidden locally until the server confirms them.
- Activity is written to the local log first. The Logs tab uploads unsynchronized log entries with a per-device idempotency key. Admins can view the full server activity history; regular users can view only their own entries.
- The Logs tab retries synchronization when opened, when the app returns to the foreground, and periodically while it remains active. Use **Sync Now** to request a sync manually.
- Passwords for accounts created offline are never stored in SQLite. Enter a password for each queued creation in the Logs tab before syncing it.

A user must sign in successfully at least once while online before the app can use that cached session offline. Account administration still requires a valid administrator session when queued changes reach Supabase.

## Android APK

1. Install dependencies with `npm install`.
2. Link the repository to an Expo/EAS project: `npm run eas:init`. This adds `extra.eas.projectId` to `app.json`.
3. Configure these EAS environment variables for the build environment:
   - `EXPO_PUBLIC_SUPABASE_URL`
   - `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
4. Build an installable APK: `npm run build:android:apk`.

The `preview` EAS profile produces an APK for direct Android installation. The `production` profile produces an Android App Bundle for Play Store distribution.

## Local checks

```bash
npx expo lint
npx tsc --noEmit
npx expo-doctor
```
