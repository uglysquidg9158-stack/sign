import React from 'react';
import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function TabLayout() {
    const insets = useSafeAreaInsets();

    return (
        <Tabs
            screenOptions={{
                headerShown: false,
                tabBarStyle: [
                    styles.tabBar,
                    {
                        height: 56 + insets.bottom,
                        paddingBottom: Math.max(insets.bottom, 8),
                    },
                ],
                tabBarActiveTintColor: '#000000',
                tabBarInactiveTintColor: '#555555',
                tabBarLabelStyle: styles.tabLabel,
                tabBarHideOnKeyboard: true,
            }}
        >
            <Tabs.Screen
                name="list"
                options={{
                    title: 'List',
                    tabBarIcon: ({ focused, size }) => (
                        <Ionicons
                            name="people-outline"
                            size={size}
                            color={focused ? '#000000' : '#575757'}
                        />
                    ),
                }}
            />

            <Tabs.Screen
                name="logs"
                options={{
                    title: 'Logs',
                    tabBarIcon: ({ focused, size }) => (
                        <Ionicons
                            name="document-text-outline"
                            size={size}
                            color={focused ? '#000000' : '#575757'}
                        />
                    ),
                }}
            />

            <Tabs.Screen
                name="profile"
                options={{
                    title: 'Profile',
                    tabBarIcon: ({ focused, size }) => (
                        <Ionicons
                            name="person-outline"
                            size={size}
                            color={focused ? '#000000' : '#575757'}
                        />
                    ),
                }}
            />
        </Tabs>
    );
}

const styles = StyleSheet.create({
    tabBar: {
        backgroundColor: '#b4b4b4',
        borderTopColor: '#334155',
        borderTopWidth: 1,
        paddingTop: 8,
    },

    tabLabel: {
        fontSize: 12,
        fontWeight: '600',
    },
});
