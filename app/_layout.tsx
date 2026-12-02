import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import * as Network from 'expo-network';
import { supabase } from '../lib/supabase';
import { restoreServerSession } from '../database/account';

export default function RootLayout() {
    useEffect(() => {
        let disposed = false;
        let online: boolean | null = null;
        let recovery: Promise<void> | null = null;

        const applyConnectivity = async (connected: boolean, internetReachable?: boolean | null) => {
            if (disposed) return;
            // A Wi-Fi/mobile connection without confirmed internet is still offline
            // for Supabase. Do not let auto-refresh consume retries while disconnected.
            const nextOnline = connected && internetReachable === true;
            const wasOnline = online;
            online = nextOnline;

            if (!nextOnline) {
                if (Platform.OS !== 'web') await supabase.auth.stopAutoRefresh();
                return;
            }

            if (Platform.OS !== 'web' && AppState.currentState === 'active') {
                await supabase.auth.startAutoRefresh();
            }

            if (wasOnline !== true && !recovery) {
                recovery = (async () => {
                    try {
                        // Revalidate the persisted refresh token once internet is back.
                        await restoreServerSession();
                    } finally {
                        recovery = null;
                    }
                })();
                await recovery;
            }
        };

        const readConnectivity = async () => {
            try {
                const state = await Network.getNetworkStateAsync();
                await applyConnectivity(state.isConnected === true, state.isInternetReachable);
            } catch {
                // Do not assume online when Android cannot confirm internet access.
            }
        };

        void readConnectivity();
        const networkSubscription = Network.addNetworkStateListener((state) => {
            void applyConnectivity(state.isConnected === true, state.isInternetReachable);
        });

        const appSubscription = AppState.addEventListener('change', (state) => {
            if (state === 'active') {
                void readConnectivity();
            } else if (Platform.OS !== 'web') {
                void supabase.auth.stopAutoRefresh();
            }
        });

        return () => {
            disposed = true;
            networkSubscription.remove();
            appSubscription.remove();
            if (Platform.OS !== 'web') void supabase.auth.stopAutoRefresh();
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
