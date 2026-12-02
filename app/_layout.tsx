import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import * as Network from 'expo-network';
import { supabase } from '../lib/supabase';
import { restoreServerSession } from '../database/account';

export default function RootLayout() {
    useEffect(() => {
        let wasOnline: boolean | null = null;
        let disposed = false;

        const checkNetwork = async () => {
            try {
                const state = await Network.getNetworkStateAsync();
                const online = state.isConnected === true && state.isInternetReachable !== false;
                if (!disposed && online && wasOnline === false) {
                    // Connectivity has returned: refresh the saved Supabase session.
                    void restoreServerSession();
                }
                if (!disposed) wasOnline = online;
                if (!disposed && online && wasOnline === null) {
                    void restoreServerSession();
                    wasOnline = online;
                }
            } catch {
                // Leave the last known state unchanged if Android cannot report it.
            }
        };

        void checkNetwork();
        const networkSubscription = Network.addNetworkStateListener((state) => {
            const online = state.isConnected === true && state.isInternetReachable !== false;
            if (online && wasOnline === false) void restoreServerSession();
            wasOnline = online;
        });

        let appSubscription: ReturnType<typeof AppState.addEventListener> | undefined;
        if (Platform.OS !== 'web') {
            if (AppState.currentState === 'active') void supabase.auth.startAutoRefresh();
            appSubscription = AppState.addEventListener('change', (state) => {
                if (state === 'active') {
                    void supabase.auth.startAutoRefresh();
                    void checkNetwork();
                    // Also re-check on foreground in case Android missed a network event.
                    void restoreServerSession();
                } else {
                    void supabase.auth.stopAutoRefresh();
                }
            });
        }

        return () => {
            disposed = true;
            networkSubscription.remove();
            appSubscription?.remove();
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
