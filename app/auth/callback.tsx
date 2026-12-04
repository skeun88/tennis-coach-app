import { useEffect } from 'react';
import { View, ActivityIndicator } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { supabase } from '../../lib/supabase';

// Android: Google OAuth가 tenniscoach://auth/callback?code=... 으로 리다이렉트하면
// Expo Router가 이 라우트를 처리. PKCE code를 교환하고 탭으로 이동.
export default function AuthCallback() {
  const params = useLocalSearchParams<{ code?: string }>();
  const router = useRouter();

  useEffect(() => {
    const code = params.code;
    if (!code) {
      router.replace('/(auth)/login');
      return;
    }

    supabase.auth
      .exchangeCodeForSession(`tenniscoach://auth/callback?code=${encodeURIComponent(code)}`)
      .then(({ error }) => {
        if (!error) {
          router.replace('/(tabs)');
          return;
        }
        // _layout.tsx Linking 핸들러가 이미 교환했을 수 있으므로 세션 확인
        return supabase.auth.getSession().then(({ data: { session } }) => {
          router.replace(session ? '/(tabs)' : '/(auth)/login');
        });
      })
      .catch(() => {
        router.replace('/(auth)/login');
      });
  }, []);

  return (
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#fff' }}>
      <ActivityIndicator size="large" />
    </View>
  );
}
