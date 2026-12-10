import { useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  KeyboardAvoidingView, Platform, ActivityIndicator, SafeAreaView, Alert,
} from 'react-native';
import { useRouter } from 'expo-router';
import { supabase } from '../../lib/supabase';
import { Ionicons } from '@expo/vector-icons';

const TERRACOTTA = '#C0755A';
const DARK_BROWN = '#3E2B22';
const WARM_GRAY = '#9E8E85';
const CREAM = '#F7F0E9';
const WARM_GRAY_BORDER = '#D9CFC9';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export default function CompanionActivateScreen() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const isReady = code.trim().length >= 6;

  async function handleActivate() {
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) { setError('초대 코드를 입력해주세요.'); return; }

    setLoading(true);
    setError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        setError('세션이 만료됐습니다. 다시 로그인해주세요.');
        return;
      }

      const res = await fetch(`${SUPABASE_URL}/functions/v1/activate-companion`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ invite_code: trimmed }),
      });

      const data = await res.json();

      if (data?.already_activated) {
        router.replace('/(companion)');
        return;
      }

      if (!res.ok) {
        const msg =
          data?.message ??
          (data?.error === 'invalid_code' ? '유효하지 않은 초대 코드입니다.\n관리자에게 다시 확인해주세요.' :
           data?.error === 'code_used' ? '이미 사용된 초대 코드입니다.\n관리자에게 새 코드를 요청해주세요.' :
           data?.error === 'code_expired' ? '만료된 초대 코드입니다.\n관리자에게 새 코드를 요청해주세요.' :
           data?.error === 'limit_exceeded' ? '입력 횟수를 초과했습니다.\n관리자에게 새 코드를 요청해주세요.' :
           data?.error === 'account_inactive' ? '비활성화된 계정입니다. 관리자에게 문의해주세요.' :
           '오류가 발생했습니다. 다시 시도해주세요.');
        setError(msg);
        return;
      }

      router.replace('/(companion)');
    } catch {
      setError('인터넷 연결을 확인하고 다시 시도해주세요.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSignOut() {
    Alert.alert('로그아웃', '로그아웃 하시겠습니까?', [
      { text: '취소', style: 'cancel' },
      { text: '로그아웃', style: 'destructive', onPress: () => supabase.auth.signOut() },
    ]);
  }

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <SafeAreaView style={styles.safeHeader}>
        <TouchableOpacity onPress={handleSignOut} style={styles.logoutBtn}>
          <Ionicons name="log-out-outline" size={20} color={WARM_GRAY} />
          <Text style={styles.logoutText}>로그아웃</Text>
        </TouchableOpacity>
      </SafeAreaView>

      <View style={styles.container}>
        <View style={styles.iconWrap}>
          <Ionicons name="people-outline" size={48} color={TERRACOTTA} />
        </View>
        <Text style={styles.title}>동승자 권한 활성화</Text>
        <Text style={styles.subtitle}>
          담당 코치에게 받은{'\n'}동승자 초대 코드를 입력해주세요
        </Text>

        <View style={styles.card}>
          <Text style={styles.inputLabel}>초대 코드</Text>
          <TextInput
            style={styles.input}
            placeholder="초대 코드 입력"
            placeholderTextColor="#B0B0B0"
            value={code}
            onChangeText={v => { setCode(v.toUpperCase()); setError(''); }}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={12}
            returnKeyType="done"
            onSubmitEditing={handleActivate}
          />
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
        </View>

        <TouchableOpacity
          style={[styles.btn, (!isReady || loading) && styles.btnDisabled]}
          onPress={handleActivate}
          disabled={!isReady || loading}
          activeOpacity={0.8}
        >
          {loading
            ? <ActivityIndicator color="#fff" />
            : <Text style={styles.btnText}>활성화</Text>
          }
        </TouchableOpacity>

        <Text style={styles.helpText}>
          초대 코드가 없다면 관리자에게 문의해주세요
        </Text>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: CREAM },
  safeHeader: { paddingHorizontal: 20, paddingTop: Platform.OS === 'ios' ? 0 : 16 },
  logoutBtn: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-end', padding: 12, gap: 4 },
  logoutText: { fontSize: 13, color: WARM_GRAY },
  container: { flex: 1, paddingHorizontal: 28, justifyContent: 'center', paddingBottom: 48 },
  iconWrap: {
    width: 88, height: 88, borderRadius: 44,
    backgroundColor: '#EDE6DF',
    alignItems: 'center', justifyContent: 'center',
    alignSelf: 'center', marginBottom: 24,
  },
  title: { fontSize: 22, fontWeight: '700', color: DARK_BROWN, textAlign: 'center', marginBottom: 10 },
  subtitle: { fontSize: 15, color: WARM_GRAY, textAlign: 'center', lineHeight: 22, marginBottom: 32 },
  card: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 20,
    marginBottom: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 3,
  },
  inputLabel: { fontSize: 13, fontWeight: '700', color: DARK_BROWN, marginBottom: 10 },
  input: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 5,
    color: DARK_BROWN,
    borderWidth: 1.5,
    borderColor: WARM_GRAY_BORDER,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: CREAM,
  },
  errorText: { fontSize: 13, color: TERRACOTTA, marginTop: 8, lineHeight: 18 },
  btn: {
    backgroundColor: TERRACOTTA,
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
    marginBottom: 16,
    minHeight: 48,
  },
  btnDisabled: { opacity: 0.45 },
  btnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  helpText: { fontSize: 12, color: WARM_GRAY, textAlign: 'center', lineHeight: 18 },
});
