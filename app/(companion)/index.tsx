import { useState, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  Alert, ScrollView, ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { supabase } from '../../lib/supabase';
import { Colors } from '../../lib/theme';

const TERRA = Colors.primary;
const DARK = Colors.foreground;
const GRAY = Colors.mutedFg;
const CREAM = Colors.background;
const BORDER = Colors.border;

interface LessonRow {
  id: string;
  title: string;
  date: string;
  start_time: string;
  end_time: string;
  location: string | null;
}

function formatTime(t: string) {
  const [h, m] = t.split(':');
  const hour = parseInt(h, 10);
  const ampm = hour < 12 ? '오전' : '오후';
  const h12 = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
  return `${ampm} ${h12}:${m}`;
}

function formatDateLabel(dateStr: string) {
  const d = new Date(dateStr + 'T00:00:00');
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  const mm = d.getMonth() + 1;
  const dd = d.getDate();
  const day = days[d.getDay()];
  return `${mm}월 ${dd}일 (${day})`;
}

function getTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getWeekEndStr() {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

export default function CompanionHome() {
  const [lessons, setLessons] = useState<LessonRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [noCoach, setNoCoach] = useState(false);

  const loadSchedule = useCallback(async () => {
    setLoading(true);
    setNoCoach(false);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      // 동승자 프로필 → coach_id 확인
      const { data: profile } = await supabase
        .from('companion_profiles')
        .select('coach_id, is_active')
        .eq('user_id', session.user.id)
        .maybeSingle();

      if (!profile?.coach_id) {
        setNoCoach(true);
        setLessons([]);
        setLoading(false);
        return;
      }

      const today = getTodayStr();
      const weekEnd = getWeekEndStr();

      const { data, error } = await supabase
        .from('lessons')
        .select('id, title, date, start_time, end_time, location')
        .gte('date', today)
        .lte('date', weekEnd)
        .order('date')
        .order('start_time');

      if (!error && data) setLessons(data);
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { loadSchedule(); }, [loadSchedule]));

  async function handleSignOut() {
    Alert.alert('로그아웃', '동승자 계정에서 로그아웃할까요?', [
      { text: '취소', style: 'cancel' },
      { text: '로그아웃', style: 'destructive', onPress: () => supabase.auth.signOut() },
    ]);
  }

  const today = getTodayStr();
  const todayLessons = lessons.filter(l => l.date === today);
  const upcomingLessons = lessons.filter(l => l.date > today);

  // 날짜별 그룹
  const grouped: Record<string, LessonRow[]> = {};
  for (const l of upcomingLessons) {
    if (!grouped[l.date]) grouped[l.date] = [];
    grouped[l.date].push(l);
  }
  const groupedDates = Object.keys(grouped).sort();

  function LessonCard({ lesson }: { lesson: LessonRow }) {
    return (
      <View style={styles.lessonCard}>
        <View style={styles.lessonTime}>
          <Text style={styles.lessonTimeText}>{formatTime(lesson.start_time)}</Text>
          <Text style={styles.lessonTimeSep}>~</Text>
          <Text style={styles.lessonTimeText}>{formatTime(lesson.end_time)}</Text>
        </View>
        <View style={styles.lessonInfo}>
          <Text style={styles.lessonTitle} numberOfLines={1}>{lesson.title || '레슨'}</Text>
          {lesson.location ? (
            <View style={styles.lessonLocRow}>
              <Ionicons name="location-outline" size={12} color={GRAY} />
              <Text style={styles.lessonLoc} numberOfLines={1}>{lesson.location}</Text>
            </View>
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Text style={styles.wordmark}>KERRI</Text>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>동승자</Text>
          </View>
        </View>
        <TouchableOpacity onPress={handleSignOut} style={styles.logoutBtn}>
          <Ionicons name="log-out-outline" size={22} color={GRAY} />
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={TERRA} />
        </View>
      ) : noCoach ? (
        <View style={styles.center}>
          <Ionicons name="link-outline" size={48} color={GRAY} style={{ marginBottom: 16 }} />
          <Text style={styles.emptyTitle}>코치 연결 준비 중</Text>
          <Text style={styles.emptyDesc}>
            코치님이 초대 코드를 발급하면{'\n'}일정을 볼 수 있어요.
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
          {/* 오늘 */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>오늘</Text>
            {todayLessons.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyCardText}>오늘 예정된 레슨이 없어요</Text>
              </View>
            ) : (
              todayLessons.map(l => <LessonCard key={l.id} lesson={l} />)
            )}
          </View>

          {/* 이번 주 */}
          {groupedDates.length > 0 && (
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>이번 주 일정</Text>
              {groupedDates.map(date => (
                <View key={date} style={styles.dateGroup}>
                  <Text style={styles.dateLabel}>{formatDateLabel(date)}</Text>
                  {grouped[date].map(l => <LessonCard key={l.id} lesson={l} />)}
                </View>
              ))}
            </View>
          )}

          {todayLessons.length === 0 && groupedDates.length === 0 && (
            <View style={styles.center}>
              <Ionicons name="calendar-outline" size={40} color={GRAY} style={{ marginBottom: 12 }} />
              <Text style={styles.emptyTitle}>이번 주 일정 없음</Text>
            </View>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: CREAM },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
    backgroundColor: CREAM,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  wordmark: { fontSize: 15, fontWeight: '800', color: TERRA, letterSpacing: 2 },
  badge: {
    backgroundColor: Colors.primaryLight,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeText: { fontSize: 11, fontWeight: '600', color: TERRA },
  logoutBtn: { padding: 8 },

  scroll: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 48 },
  section: { marginBottom: 32 },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: GRAY, letterSpacing: 0.5, marginBottom: 12 },

  lessonCard: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 14,
    marginBottom: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  lessonTime: { alignItems: 'center', marginRight: 14, minWidth: 60 },
  lessonTimeText: { fontSize: 12, fontWeight: '600', color: TERRA },
  lessonTimeSep: { fontSize: 10, color: GRAY, lineHeight: 14 },
  lessonInfo: { flex: 1, justifyContent: 'center' },
  lessonTitle: { fontSize: 15, fontWeight: '600', color: DARK, marginBottom: 3 },
  lessonLocRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  lessonLoc: { fontSize: 12, color: GRAY, flex: 1 },

  dateGroup: { marginBottom: 16 },
  dateLabel: { fontSize: 13, fontWeight: '600', color: DARK, marginBottom: 8 },

  emptyCard: {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 20,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: BORDER,
    borderStyle: 'dashed',
  },
  emptyCardText: { fontSize: 14, color: GRAY },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, paddingTop: 80 },
  emptyTitle: { fontSize: 16, fontWeight: '600', color: DARK, marginBottom: 8, textAlign: 'center' },
  emptyDesc: { fontSize: 14, color: GRAY, textAlign: 'center', lineHeight: 20 },
});
