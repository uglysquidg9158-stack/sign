import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import * as Network from 'expo-network';
import { supabase } from '../lib/supabase';
import { restoreServerSession } from '../database/account';

export default function RootLayout() {
    useEffect(() => {
        if (Platform.OS === 'web') return;

        let disposed = false;
        let recovery: Promise<void> | null = null;

        // Recover once connectivity is genuinely back. This is deliberately
        // separate from the offline login: local verification must never
        // erase the persisted Supabase refresh token.
        const recoverSession = () => {
            if (recovery) return;
            recovery = (async () => {
                try {
                    const state = await Network.getNetworkStateAsync();
                    if (
                        !disposed &&
                        state.isConnected === true &&
                        state.isInternetReachable !== false
                    ) {
                        await restoreServerSession();
                    }
                } catch (error) {
                    console.warn('Could not restore the Supabase session after reconnect:', error);
                } finally {
                    recovery = null;
                }
            })();
        };

        if (AppState.currentState === 'active') {
            void supabase.auth.startAutoRefresh();
            recoverSession();
        }

        const appSubscription = AppState.addEventListener('change', (state) => {
            if (state === 'active') {
                void supabase.auth.startAutoRefresh();
                recoverSession();
            } else {
                void supabase.auth.stopAutoRefresh();
            }
        });

        const networkSubscription = Network.addNetworkStateListener((state) => {
            if (state.isConnected === true && state.isInternetReachable !== false) {
                recoverSession();
            }
        });

        return () => {
            disposed = true;
            appSubscription.remove();
            networkSubscription.remove();
            void supabase.auth.stopAutoRefresh();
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
