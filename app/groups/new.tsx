import { useState, useEffect, useCallback } from 'react';
import {
  View, Text, StyleSheet, TextInput, TouchableOpacity,
  ScrollView, Alert, ActivityIndicator, KeyboardAvoidingView, Platform, Modal, FlatList,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '../../lib/supabase';
import { Colors } from '../../lib/theme';
import SettingsHeader from '../../components/SettingsHeader';
import { ScheduleSection, ScheduleType, DayTimes, DateEntry } from '../../components/ScheduleSection';

const DAYS_KR = ['일', '월', '화', '수', '목', '금', '토'];
const DURATION_OPTIONS = [30, 40, 50, 60, 70, 80, 90, 100, 110, 120];

function toKSTDateStr(d: Date): string {
  const kst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().split('T')[0];
}

function minutesToTime(m: number): string {
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

export default function GroupNewScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ groupId?: string }>();
  const isEdit = !!params.groupId;

  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);

  const [groupName, setGroupName] = useState('');
  const [maxMembers, setMaxMembers] = useState('');
  const [duration, setDuration] = useState(60);
  const [scheduleType, setScheduleType] = useState<ScheduleType>('later');
  const [scheduleDays, setScheduleDays] = useState<number[]>([]);
  const [dayTimes, setDayTimes] = useState<DayTimes>({});
  const [byDateEntries, setByDateEntries] = useState<DateEntry[]>([]);
  const [startDate, setStartDate] = useState(toKSTDateStr(new Date()));
  const [lessonCount, setLessonCount] = useState('');
  const [showDurationPicker, setShowDurationPicker] = useState(false);

  const [lessonPackages, setLessonPackages] = useState<any[]>([]);
  const [selectedPackageId, setSelectedPackageId] = useState<string | null>(null);
  const [showPackagePicker, setShowPackagePicker] = useState(false);

  useFocusEffect(useCallback(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data: pkgs } = await supabase.from('lesson_packages').select('*').eq('coach_id', user.id).order('created_at', { ascending: false });
      setLessonPackages(pkgs ?? []);

      if (!isEdit) return;
      setLoading(true);
      const { data, error } = await supabase
        .from('kids_classes')
        .select('*')
        .eq('id', params.groupId!)
        .maybeSingle();
      if (error || !data) { Alert.alert('오류', '그룹 정보를 불러오지 못했어요.'); router.back(); return; }
      setGroupName(data.name ?? '');
      setMaxMembers(data.max_members ? String(data.max_members) : '');
      setDuration(data.duration_minutes ?? 60);
      setLessonCount(data.lesson_count ? String(data.lesson_count) : '');
      setSelectedPackageId(data.lesson_package_id ?? null);
      if (data.schedule_days?.length) {
        setScheduleDays(data.schedule_days);
        if (data.start_time) {
          const t = data.start_time.slice(0, 5);
          const dt: DayTimes = {};
          for (const d of data.schedule_days) dt[d] = [t];
          setDayTimes(dt);
          setScheduleType('regular');
        }
      }
      setLoading(false);
    })();
  }, [params.groupId]));

  async function handleSave() {
    if (!groupName.trim()) { Alert.alert('오류', '그룹명을 입력해주세요.'); return; }
    if (scheduleType === 'regular' && scheduleDays.length > 0) {
      const allSet = scheduleDays.every(d => (dayTimes[d]?.length ?? 0) > 0);
      if (!allSet) { Alert.alert('오류', '모든 요일에 시작 시간을 설정해주세요.'); return; }
    }

    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setSaving(false); return; }

    // 대표 start_time (첫 요일 첫 시간)
    let representativeStartTime: string | null = null;
    if (scheduleType === 'regular' && scheduleDays.length > 0) {
      const firstDay = scheduleDays[0];
      const times = dayTimes[firstDay] ?? [];
      if (times.length > 0) representativeStartTime = times[0] + ':00';
    }

    const groupPayload: any = {
      coach_id: user.id,
      name: groupName.trim(),
      max_members: maxMembers ? parseInt(maxMembers) : null,
      lesson_count: lessonCount ? parseInt(lessonCount) : null,
      duration_minutes: duration,
      schedule_days: scheduleType === 'regular' ? scheduleDays : null,
      start_time: representativeStartTime,
      lesson_package_id: selectedPackageId ?? null,
      is_active: true,
      updated_at: new Date().toISOString(),
    };

    let groupId = params.groupId;

    if (isEdit) {
      const { error } = await supabase.from('kids_classes').update(groupPayload).eq('id', groupId!);
      if (error) { setSaving(false); Alert.alert('오류', '그룹 수정에 실패했어요.'); return; }
    } else {
      const { data, error } = await supabase.from('kids_classes').insert({ ...groupPayload, created_at: new Date().toISOString() }).select('id').single();
      if (error || !data) { setSaving(false); Alert.alert('오류', '그룹 생성에 실패했어요.'); return; }
      groupId = data.id;
    }

    // 스케줄 생성 (신규 등록 시에만)
    if (!isEdit) {
      const maxCount = lessonCount ? parseInt(lessonCount) : undefined;
      if (scheduleType === 'regular' && scheduleDays.length > 0 && groupId) {
        await generateRegularLessons(user.id, groupId, groupPayload.name, scheduleDays, dayTimes, duration, startDate, maxCount);
      } else if (scheduleType === 'by_date' && byDateEntries.length > 0 && groupId) {
        await generateByDateLessons(user.id, groupId, groupPayload.name, byDateEntries, duration);
      }
    }

    setSaving(false);
    router.back();
  }

  async function generateRegularLessons(coachId: string, groupId: string, title: string, days: number[], times: DayTimes, durationMin: number, from: string, maxCount?: number) {
    const fromDate = new Date(from + 'T12:00:00+09:00');
    const toDate = new Date(fromDate);
    toDate.setDate(toDate.getDate() + (maxCount ? 365 : 60));

    // 그룹 멤버 목록
    const { data: classMembers } = await supabase.from('kids_class_members').select('member_id').eq('class_id', groupId).eq('is_active', true);
    const memberIds = (classMembers ?? []).map((m: any) => m.member_id);

    const lessonsToInsert: any[] = [];
    const cur = new Date(fromDate);
    while (cur <= toDate) {
      if (maxCount && lessonsToInsert.length >= maxCount) break;
      const dow = cur.getDay();
      if (days.includes(dow)) {
        const dayTimeList = times[dow] ?? [];
        for (const t of dayTimeList) {
          if (maxCount && lessonsToInsert.length >= maxCount) break;
          const [hh, mm] = t.split(':').map(Number);
          const startMin = hh * 60 + mm;
          const endMin = startMin + durationMin;
          lessonsToInsert.push({
            coach_id: coachId,
            title,
            date: toKSTDateStr(cur),
            start_time: t + ':00',
            end_time: minutesToTime(endMin) + ':00',
            group_id: groupId,
            source: 'manual',
          });
        }
      }
      cur.setDate(cur.getDate() + 1);
    }

    if (lessonsToInsert.length === 0) return;

    // 중복 체크: 이미 존재하는 날짜+시간 제외
    const dates = [...new Set(lessonsToInsert.map(l => l.date))];
    const { data: existing } = await supabase.from('lessons').select('date, start_time').eq('coach_id', coachId).eq('group_id', groupId).in('date', dates);
    const existingSet = new Set((existing ?? []).map((l: any) => `${l.date}_${l.start_time}`));
    const filtered = lessonsToInsert.filter(l => !existingSet.has(`${l.date}_${l.start_time}`));
    if (filtered.length === 0) return;

    const { data: insertedLessons } = await supabase.from('lessons').insert(filtered).select('id');
    if (!insertedLessons || memberIds.length === 0) return;

    // lesson_members 연결
    const lmRows: any[] = [];
    for (const lesson of insertedLessons) {
      for (const memberId of memberIds) {
        lmRows.push({ lesson_id: lesson.id, member_id: memberId });
      }
    }
    if (lmRows.length > 0) await supabase.from('lesson_members').insert(lmRows);
  }

  async function generateByDateLessons(coachId: string, groupId: string, title: string, entries: DateEntry[], durationMin: number) {
    const { data: classMembers } = await supabase.from('kids_class_members').select('member_id').eq('class_id', groupId).eq('is_active', true);
    const memberIds = (classMembers ?? []).map((m: any) => m.member_id);

    const lessonsToInsert = entries.map(e => {
      const [hh, mm] = e.time.split(':').map(Number);
      const startMin = hh * 60 + mm;
      return {
        coach_id: coachId,
        title,
        date: e.date,
        start_time: e.time + ':00',
        end_time: minutesToTime(startMin + durationMin) + ':00',
        group_id: groupId,
        source: 'manual',
      };
    });

    const { data: insertedLessons } = await supabase.from('lessons').insert(lessonsToInsert).select('id');
    if (!insertedLessons || memberIds.length === 0) return;

    const lmRows: any[] = [];
    for (const lesson of insertedLessons) {
      for (const memberId of memberIds) {
        lmRows.push({ lesson_id: lesson.id, member_id: memberId });
      }
    }
    if (lmRows.length > 0) await supabase.from('lesson_members').insert(lmRows);
  }

  if (loading) {
    return (
      <View style={styles.container}>
        <SettingsHeader title={isEdit ? '그룹 수정' : '그룹 추가'} />
        <ActivityIndicator style={{ marginTop: 40 }} color={Colors.primary} />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.container}>
        <SettingsHeader title={isEdit ? '그룹 수정' : '그룹 추가'} />
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">

          <Text style={styles.sectionLabel}>그룹명 *</Text>
          <TextInput
            style={styles.input}
            placeholder="예: 주니어 A반"
            placeholderTextColor={Colors.placeholder}
            value={groupName}
            onChangeText={setGroupName}
            maxLength={30}
          />

          <Text style={styles.sectionLabel}>정원</Text>
          <TextInput
            style={styles.input}
            placeholder="미입력 시 제한 없음"
            placeholderTextColor={Colors.placeholder}
            value={maxMembers}
            onChangeText={t => setMaxMembers(t.replace(/[^0-9]/g, ''))}
            keyboardType="number-pad"
          />

          <Text style={styles.sectionLabel}>총 레슨 횟수</Text>
          <TextInput
            style={styles.input}
            placeholder="미입력 시 60일치 자동 생성"
            placeholderTextColor={Colors.placeholder}
            value={lessonCount}
            onChangeText={t => setLessonCount(t.replace(/[^0-9]/g, ''))}
            keyboardType="number-pad"
          />

          <Text style={styles.sectionLabel}>레슨 시간</Text>
          <TouchableOpacity style={styles.input} onPress={() => setShowDurationPicker(v => !v)}>
            <Text style={{ fontSize: 15, color: Colors.foreground }}>{duration}분</Text>
          </TouchableOpacity>
          {showDurationPicker && (
            <View style={styles.durationRow}>
              {DURATION_OPTIONS.map(d => (
                <TouchableOpacity
                  key={d}
                  style={[styles.durationBtn, duration === d && styles.durationBtnActive]}
                  onPress={() => { setDuration(d); setShowDurationPicker(false); }}
                >
                  <Text style={[styles.durationText, duration === d && styles.durationTextActive]}>{d}분</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          <Text style={styles.sectionLabel}>레슨권</Text>
          <TouchableOpacity style={styles.input} onPress={() => setShowPackagePicker(true)}>
            {selectedPackageId ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 15, color: Colors.foreground }}>
                  {lessonPackages.find(p => p.id === selectedPackageId)?.title ?? '(알 수 없음)'}
                </Text>
                <TouchableOpacity onPress={() => setSelectedPackageId(null)}>
                  <Ionicons name="close-circle" size={18} color={Colors.mutedFg} />
                </TouchableOpacity>
              </View>
            ) : (
              <Text style={{ fontSize: 15, color: Colors.placeholder }}>레슨권 선택 (선택사항)</Text>
            )}
          </TouchableOpacity>

          <Text style={[styles.sectionLabel, { marginTop: 16 }]}>수업 일정</Text>
          <ScheduleSection
            scheduleType={scheduleType}
            onScheduleTypeChange={setScheduleType}
            scheduleDays={scheduleDays}
            onDaysChange={setScheduleDays}
            dayTimes={dayTimes}
            onDayTimesChange={setDayTimes}
            byDateEntries={byDateEntries}
            onByDateEntriesChange={setByDateEntries}
            startDate={startDate}
            onStartDateChange={setStartDate}
            startDateLabel="시작 날짜"
            lessonDuration={duration}
          />

          <TouchableOpacity
            style={[styles.saveBtn, saving && { opacity: 0.6 }]}
            onPress={handleSave}
            disabled={saving}
          >
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.saveBtnText}>{isEdit ? '수정 완료' : '그룹 생성'}</Text>
            }
          </TouchableOpacity>
        </ScrollView>
      </View>
      {/* 레슨권 선택 모달 */}
      <Modal visible={showPackagePicker} transparent animationType="slide" onRequestClose={() => setShowPackagePicker(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 40, maxHeight: '70%' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#EDE0D4' }}>
              <Text style={{ fontSize: 16, fontWeight: '700', color: '#3E2B22' }}>레슨권 선택</Text>
              <TouchableOpacity onPress={() => setShowPackagePicker(false)}>
                <Ionicons name="close" size={22} color={Colors.mutedFg} />
              </TouchableOpacity>
            </View>
            {lessonPackages.length === 0 ? (
              <View style={{ padding: 24, alignItems: 'center' }}>
                <Text style={{ fontSize: 14, color: Colors.mutedFg }}>등록된 레슨권이 없어요.</Text>
              </View>
            ) : (
              <FlatList
                data={lessonPackages}
                keyExtractor={item => item.id}
                contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 8 }}
                renderItem={({ item }) => {
                  const isSelected = item.id === selectedPackageId;
                  return (
                    <TouchableOpacity
                      onPress={() => { setSelectedPackageId(item.id); setShowPackagePicker(false); }}
                      style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#F0E8E0', gap: 12 }}
                    >
                      <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: isSelected ? Colors.primary : Colors.border, backgroundColor: isSelected ? Colors.primary : 'transparent', justifyContent: 'center', alignItems: 'center' }}>
                        {isSelected && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#fff' }} />}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 15, fontWeight: '600', color: '#3E2B22' }}>{item.title}</Text>
                        <Text style={{ fontSize: 13, color: Colors.mutedFg, marginTop: 2 }}>
                          {item.total_credits}회 · {item.duration_minutes}분 · {item.price?.toLocaleString()}원
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                }}
              />
            )}
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F7F0E9' },
  scroll: { padding: 20, paddingBottom: 60 },
  sectionLabel: { fontSize: 13, fontWeight: '600', color: Colors.mutedFg, marginBottom: 6 },
  input: {
    backgroundColor: '#fff',
    borderRadius: 12, borderWidth: 1, borderColor: '#EDE0D4',
    paddingHorizontal: 14, paddingVertical: 12,
    fontSize: 15, color: '#3E2B22',
    marginBottom: 14,
  },
  durationRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  durationBtn: {
    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10,
    backgroundColor: '#fff', borderWidth: 1, borderColor: '#EDE0D4',
  },
  durationBtnActive: { backgroundColor: '#C0755A', borderColor: '#C0755A' },
  durationText: { fontSize: 14, fontWeight: '600', color: '#3E2B22' },
  durationTextActive: { color: '#fff' },
  saveBtn: {
    backgroundColor: '#C0755A', borderRadius: 14,
    paddingVertical: 15, alignItems: 'center', marginTop: 24,
    shadowColor: '#C0755A', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.25, shadowRadius: 8, elevation: 3,
  },
  saveBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
