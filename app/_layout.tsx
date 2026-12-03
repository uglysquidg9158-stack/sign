import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import * as Network from 'expo-network';
import { supabase } from '../lib/supabase';
import { getLoggedInAccount, isServerReachable, restoreServerSession } from '../database/account';

export default function RootLayout() {
    useEffect(() => {
        if (Platform.OS === 'web') return;

        let disposed = false;
        let connectivitySequence = 0;
        let online: boolean | null = null;
        let refreshStarted = false;
        let recovery: Promise<void> | null = null;

        const stopRefresh = async () => {
            if (!refreshStarted) return;
            refreshStarted = false;
            try {
                await supabase.auth.stopAutoRefresh();
            } catch (error) {
                console.warn('[connectivity] Could not stop Supabase auto-refresh:', error);
            }
        };

        // Keep Auth asleep while offline. Restore the persisted session only
        // after the real Supabase endpoint responds, then start auto-refresh.
        const recoverAndStartRefresh = async () => {
            if (recovery) {
                await recovery;
                return;
            }

            recovery = (async () => {
                try {
                    // The connectivity probe immediately before this call already
                    // confirmed the backend, so do not make a duplicate health request.
                    // Recover against the locally selected account, not an
                    // arbitrary previously persisted Supabase session. This matters
                    // after offline sign-in: a valid token for another account must
                    // not make the app appear authenticated as the wrong user.
                    const account = await getLoggedInAccount();
                    await restoreServerSession(account?.id, true);
                } catch (error) {
                    console.warn('[connectivity] Session recovery failed:', error);
                }

                if (!disposed && online === true && AppState.currentState === 'active') {
                    try {
                        await supabase.auth.startAutoRefresh();
                        if (!disposed && online === true && AppState.currentState === 'active') {
                            refreshStarted = true;
                        } else {
                            await supabase.auth.stopAutoRefresh();
                        }
                    } catch (error) {
                        console.warn('[connectivity] Could not start Supabase auto-refresh:', error);
                    }
                }
            })();

            const pending = recovery;
            try {
                await pending;
            } finally {
                if (recovery === pending) recovery = null;
            }
        };

        const applyConnectivity = async (connected: boolean) => {
            const sequence = ++connectivitySequence;
            let serverReachable = false;

            if (connected) {
                // isInternetReachable can be stale or falsely negative on Android.
                // A successful request to our actual backend is the source of truth.
                serverReachable = await isServerReachable(1800);
            }

            if (disposed || sequence !== connectivitySequence) return;

            const wasOnline = online;
            online = serverReachable;

            if (!serverReachable) {
                await stopRefresh();
                return;
            }

            if (AppState.currentState !== 'active') return;

            // Recover only on offline->online or when returning to foreground.
            if (wasOnline !== true || !refreshStarted) {
                await recoverAndStartRefresh();
            }
        };

        const readConnectivity = async () => {
            try {
                const state = await Network.getNetworkStateAsync();
                await applyConnectivity(state.isConnected === true);
            } catch (error) {
                console.warn('[connectivity] Could not read network state:', error);
                await applyConnectivity(false);
            }
        };

        void readConnectivity();

        const networkSubscription = Network.addNetworkStateListener((state) => {
            void applyConnectivity(state.isConnected === true);
        });

        const appSubscription = AppState.addEventListener('change', (state) => {
            if (state === 'active') {
                void readConnectivity();
            } else {
                // Invalidate a pending probe so it cannot restart refresh in background.
                connectivitySequence += 1;
                void stopRefresh();
            }
        });

        return () => {
            disposed = true;
            connectivitySequence += 1;
            networkSubscription.remove();
            appSubscription.remove();
            void stopRefresh();
        };
    }, []);

    return (
        <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="signIn" />
            <Stack.Screen name="signup" />
            <Stack.Screen name="tabs" />
        </Stack>
    );
}
