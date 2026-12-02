import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { supabase } from '../lib/supabase';

export default function RootLayout() {
    useEffect(() => {
        if (Platform.OS === 'web') return;

        // Supabase's auto-refresh lifecycle should follow the app lifecycle,
        // not network reachability. When offline, Auth can retry refreshes;
        // stopping and restarting it on every network transition can race
        // with manual session recovery and refresh-token rotation.
        if (AppState.currentState === 'active') {
            void supabase.auth.startAutoRefresh();
        }

        const subscription = AppState.addEventListener('change', (state) => {
            if (state === 'active') {
                void supabase.auth.startAutoRefresh();
            } else {
                void supabase.auth.stopAutoRefresh();
            }
        });

        return () => {
            subscription.remove();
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
