import { useState, useEffect, useCallback } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, ScrollView,
  ActivityIndicator, Alert, Share,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import SettingsHeader from '../../components/SettingsHeader';

const TERRA = '#C0755A';
const DARK = '#3E2B22';
const GRAY = '#9E8E85';
const CREAM = '#F7F0E9';
const BORDER = '#D9CFC9';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

interface InviteCode {
  id: string;
  code: string;
  is_used: boolean;
  created_at: string;
}

export default function CompanionsScreen() {
  const [codes, setCodes] = useState<InviteCode[]>([]);
  const [loadingCodes, setLoadingCodes] = useState(true);
  const [generating, setGenerating] = useState(false);

  const fetchCodes = useCallback(async () => {
    setLoadingCodes(true);
    const { data, error } = await supabase
      .from('companion_invite_codes')
      .select('id, code, is_used, created_at')
      .order('created_at', { ascending: false })
      .limit(20);
    if (!error && data) setCodes(data);
    setLoadingCodes(false);
  }, []);

  useEffect(() => { fetchCodes(); }, [fetchCodes]);

  async function handleGenerate() {
    setGenerating(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('세션이 없습니다.');

      const res = await fetch(`${SUPABASE_URL}/functions/v1/generate-companion-code`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${session.access_token}`,
        },
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data?.message ?? '코드 생성 실패');

      await fetchCodes();
      Alert.alert('초대 코드 생성됨', `코드: ${data.code}\n\n동승자에게 공유해주세요.`, [
        { text: '공유', onPress: () => Share.share({ message: `KERRI 동승자 초대 코드: ${data.code}` }) },
        { text: '확인', style: 'cancel' },
      ]);
    } catch (e: any) {
      Alert.alert('오류', e.message ?? '코드 생성 중 오류가 발생했습니다.');
    } finally {
      setGenerating(false);
    }
  }

  async function handleShare(code: string) {
    Share.share({ message: `KERRI 동승자 초대 코드: ${code}` });
  }

  return (
    <View style={styles.root}>
      <SettingsHeader title="동승자 관리" />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>

        <Text style={styles.desc}>
          동승자가 코치앱에 로그인한 후 아래 초대 코드를 입력하면{'\n'}동승자 권한이 활성화됩니다.
        </Text>

        <TouchableOpacity
          style={[styles.generateBtn, generating && styles.generateBtnDisabled]}
          onPress={handleGenerate}
          disabled={generating}
          activeOpacity={0.8}
        >
          {generating
            ? <ActivityIndicator color="#fff" size="small" />
            : <>
                <Ionicons name="add-circle-outline" size={18} color="#fff" />
                <Text style={styles.generateBtnText}>새 초대 코드 발급</Text>
              </>
          }
        </TouchableOpacity>

        <Text style={styles.sectionTitle}>발급 내역</Text>

        {loadingCodes ? (
          <ActivityIndicator color={TERRA} style={{ marginTop: 24 }} />
        ) : codes.length === 0 ? (
          <Text style={styles.emptyText}>발급된 초대 코드가 없습니다</Text>
        ) : (
          <View style={styles.codeList}>
            {codes.map(item => (
              <View key={item.id} style={styles.codeRow}>
                <View style={styles.codeLeft}>
                  <Text style={[styles.codeText, item.is_used && styles.codeUsed]}>
                    {item.code}
                  </Text>
                  <Text style={styles.codeDate}>
                    {new Date(item.created_at).toLocaleDateString('ko-KR')}
                    {item.is_used ? ' · 사용됨' : ' · 미사용'}
                  </Text>
                </View>
                {!item.is_used && (
                  <TouchableOpacity
                    onPress={() => handleShare(item.code)}
                    style={styles.shareBtn}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons name="share-outline" size={18} color={TERRA} />
                  </TouchableOpacity>
                )}
              </View>
            ))}
          </View>
        )}

      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: CREAM },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 48 },
  desc: { fontSize: 14, color: GRAY, lineHeight: 20, marginBottom: 20 },
  generateBtn: {
    backgroundColor: TERRA,
    borderRadius: 12,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 28,
  },
  generateBtnDisabled: { opacity: 0.6 },
  generateBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  sectionTitle: { fontSize: 12, fontWeight: '700', color: GRAY, letterSpacing: 0.5, marginBottom: 12, textTransform: 'uppercase' },
  emptyText: { fontSize: 14, color: GRAY, textAlign: 'center', marginTop: 24 },
  codeList: {
    backgroundColor: '#fff',
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: BORDER,
  },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
  },
  codeLeft: { flex: 1 },
  codeText: { fontSize: 16, fontWeight: '700', letterSpacing: 3, color: DARK, marginBottom: 2 },
  codeUsed: { color: GRAY },
  codeDate: { fontSize: 12, color: GRAY },
  shareBtn: { padding: 4 },
});
