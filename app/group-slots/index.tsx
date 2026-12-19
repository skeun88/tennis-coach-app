import { useState, useEffect, useCallback } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Modal,
  TextInput, Alert, ActivityIndicator, KeyboardAvoidingView,
  Platform, SafeAreaView, Pressable,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '../../lib/supabase';
import { Colors, Radius } from '../../lib/theme';
import SettingsHeader from '../../components/SettingsHeader';

const BG = '#F7F0E9';
const TERRA = '#C0755A';
const TEXT = '#3E2B22';
const MUTED = '#A08070';
const CARD = '#FFFFFF';
const BORDER = '#E0CFBF';

const HOURS = Array.from({ length: 18 }, (_, i) => String(i + 6).padStart(2, '0'));
const MINUTES = ['00', '10', '20', '30', '40', '50'];

const LEVEL_OPTIONS: { key: string; label: string; desc: string; color: string }[] = [
  { key: 'beginner',    label: '초급', desc: 'NTRP 2.0 이하', color: '#4CAF50' },
  { key: 'intermediate',label: '중급', desc: 'NTRP 2.5~3.0', color: '#FF9800' },
  { key: 'advanced',    label: '고급', desc: 'NTRP 3.5 이상', color: '#9C27B0' },
];
const CAPACITY_OPTIONS = [2, 3, 4, 5, 6];

function toKSTDateStr(d: Date): string {
  const kst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().split('T')[0];
}

interface GroupSlot {
  id: string; date: string; start_time: string; end_time: string;
  title: string | null; level_group: string; max_capacity: number;
  location: string | null; status: string; booking_count: number;
}

function SlotCard({ slot, onCancel }: { slot: GroupSlot; onCancel: () => void }) {
  const cfg = LEVEL_OPTIONS.find(l => l.key === slot.level_group) ?? LEVEL_OPTIONS[0];
  const dateLabel = new Date(slot.date + 'T00:00:00').toLocaleDateString('ko-KR', { month: 'short', day: 'numeric', weekday: 'short' });
  const isFull = slot.status === 'full';
  const isCancelled = slot.status === 'cancelled';
  const spotsLeft = slot.max_capacity - slot.booking_count;

  return (
    <View style={[st.card, isCancelled && { opacity: 0.5 }]}>
      <View style={[st.cardBorder, { backgroundColor: cfg.color }]} />
      <View style={st.cardBody}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
          <View style={[st.badge, { backgroundColor: cfg.color + '20' }]}>
            <Text style={[st.badgeText, { color: cfg.color }]}>{cfg.label}</Text>
          </View>
          <Text style={{ fontSize: 11, color: MUTED }}>{cfg.desc}</Text>
          {isFull && <View style={[st.badge, { backgroundColor: '#FFEBEE' }]}><Text style={[st.badgeText, { color: '#C62828' }]}>마감</Text></View>}
          {isCancelled && <View style={[st.badge, { backgroundColor: '#F5F5F5' }]}><Text style={[st.badgeText, { color: '#9E9E9E' }]}>취소됨</Text></View>}
        </View>
        <Text style={st.slotDate}>{dateLabel} · {slot.start_time.slice(0,5)} ~ {slot.end_time.slice(0,5)}</Text>
        {slot.title ? <Text style={st.slotTitle}>{slot.title}</Text> : null}
        {slot.location ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
            <Ionicons name="location-outline" size={12} color={MUTED} />
            <Text style={st.slotMeta}>{slot.location}</Text>
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6 }}>
          <Ionicons name="people-outline" size={14} color={isFull ? '#C62828' : TERRA} />
          <Text style={{ fontSize: 13, color: isFull ? '#C62828' : TERRA, fontWeight: '700' }}>
            {slot.booking_count}/{slot.max_capacity}명 예약됨
            {!isFull && !isCancelled ? ` · ${spotsLeft}자리 남음` : ''}
          </Text>
        </View>
      </View>
      {!isCancelled && (
        <TouchableOpacity
          style={{ padding: 10 }}
          onPress={onCancel}
        >
          <Ionicons name="close-circle-outline" size={22} color={MUTED} />
        </TouchableOpacity>
      )}
    </View>
  );
}

export default function GroupSlotsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const today = toKSTDateStr(new Date());

  const [slots, setSlots] = useState<GroupSlot[]>([]);
  const [loading, setLoading] = useState(true);
  const [addModal, setAddModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showPast, setShowPast] = useState(false);

  // 새 슬롯 폼 상태
  const [date, setDate] = useState(today);
  const [startHour, setStartHour] = useState('10');
  const [startMin, setStartMin] = useState('00');
  const [endHour, setEndHour] = useState('11');
  const [endMin, setEndMin] = useState('00');
  const [level, setLevel] = useState('beginner');
  const [capacity, setCapacity] = useState(3);
  const [title, setTitle] = useState('');
  const [location, setLocation] = useState('');

  // 드롭다운 오픈 상태
  const [shOpen, setShOpen] = useState(false);
  const [smOpen, setSmOpen] = useState(false);
  const [ehOpen, setEhOpen] = useState(false);
  const [emOpen, setEmOpen] = useState(false);

  useFocusEffect(useCallback(() => { loadSlots(); }, []));

  async function loadSlots() {
    setLoading(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }

    const { data: slotsData } = await supabase
      .from('group_lesson_slots')
      .select('*')
      .eq('coach_id', user.id)
      .order('date', { ascending: false })
      .order('start_time', { ascending: true });

    if (!slotsData) { setLoading(false); return; }

    const slotIds = slotsData.map((s: any) => s.id);
    const { data: bookingsData } = slotIds.length > 0
      ? await supabase.from('group_lesson_bookings').select('slot_id').in('slot_id', slotIds).eq('status', 'confirmed')
      : { data: [] };

    const countMap: Record<string, number> = {};
    (bookingsData ?? []).forEach((b: any) => {
      countMap[b.slot_id] = (countMap[b.slot_id] ?? 0) + 1;
    });

    setSlots(slotsData.map((s: any) => ({ ...s, booking_count: countMap[s.id] ?? 0 })));
    setLoading(false);
  }

  async function handleSave() {
    if (!date) { Alert.alert('입력 오류', '날짜를 선택하세요.'); return; }
    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setSaving(false); return; }

    const startTime = `${startHour.padStart(2,'0')}:${startMin}:00`;
    const endTime = `${endHour.padStart(2,'0')}:${endMin}:00`;

    const { error } = await supabase.from('group_lesson_slots').insert({
      coach_id: user.id,
      date,
      start_time: startTime,
      end_time: endTime,
      level_group: level,
      max_capacity: capacity,
      title: title.trim() || null,
      location: location.trim() || null,
      status: 'open',
    });

    setSaving(false);
    if (error) {
      Alert.alert('오류', '슬롯 등록에 실패했어요. 다시 시도해주세요.');
      return;
    }
    setAddModal(false);
    resetForm();
    loadSlots();
  }

  async function handleCancel(slot: GroupSlot) {
    Alert.alert(
      '슬롯 취소',
      slot.booking_count > 0
        ? `이미 ${slot.booking_count}명이 예약했어요. 취소하면 회원들에게 알림이 가지 않아요. 계속할까요?`
        : '이 슬롯을 취소할까요?',
      [
        { text: '아니요', style: 'cancel' },
        { text: '취소하기', style: 'destructive', onPress: async () => {
          await supabase.from('group_lesson_slots').update({ status: 'cancelled' }).eq('id', slot.id);
          loadSlots();
        }},
      ],
    );
  }

  function resetForm() {
    setDate(today);
    setStartHour('10'); setStartMin('00');
    setEndHour('11'); setEndMin('00');
    setLevel('beginner'); setCapacity(3);
    setTitle(''); setLocation('');
    setShOpen(false); setSmOpen(false); setEhOpen(false); setEmOpen(false);
  }

  const upcoming = slots.filter(s => s.date >= today && s.status !== 'cancelled');
  const past = slots.filter(s => s.date < today || s.status === 'cancelled');

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: BG }}>
      <SettingsHeader title="그룹 레슨 슬롯" onBack={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/schedule')} />

      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 100 }}>
        {loading ? (
          <ActivityIndicator color={TERRA} style={{ marginTop: 40 }} />
        ) : (
          <>
            {/* 예정 슬롯 */}
            <View style={st.section}>
              <Text style={st.sectionTitle}>예정 슬롯 ({upcoming.length})</Text>
              {upcoming.length === 0 ? (
                <View style={st.empty}>
                  <Ionicons name="people-outline" size={36} color={MUTED} />
                  <Text style={st.emptyText}>아직 등록된 슬롯이 없어요</Text>
                  <Text style={{ fontSize: 12, color: MUTED, marginTop: 4 }}>아래 + 버튼으로 슬롯을 추가하세요</Text>
                </View>
              ) : (
                upcoming.map(slot => <SlotCard key={slot.id} slot={slot} onCancel={() => handleCancel(slot)} />)
              )}
            </View>

            {/* 지난 슬롯 토글 */}
            {past.length > 0 && (
              <TouchableOpacity style={st.pastToggle} onPress={() => setShowPast(p => !p)}>
                <Text style={st.pastToggleText}>지난 슬롯 ({past.length})</Text>
                <Ionicons name={showPast ? 'chevron-up' : 'chevron-down'} size={16} color={MUTED} />
              </TouchableOpacity>
            )}
            {showPast && past.map(slot => (
              <View style={{ paddingHorizontal: 20 }} key={slot.id}>
                <SlotCard slot={slot} onCancel={() => {}} />
              </View>
            ))}
          </>
        )}
      </ScrollView>

      {/* FAB */}
      <Pressable
        style={({ pressed }) => [st.fab, { bottom: insets.bottom + 24, backgroundColor: pressed ? '#A9624B' : TERRA }]}
        onPress={() => { resetForm(); setAddModal(true); }}
      >
        <Ionicons name="add" size={28} color="#fff" />
      </Pressable>

      {/* 슬롯 추가 모달 */}
      <Modal visible={addModal} transparent animationType="slide" onRequestClose={() => setAddModal(false)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={st.overlay}>
            <View style={[st.sheet, { paddingBottom: Math.max(40, insets.bottom + 20) }]}>
              <View style={st.sheetHandle} />
              <Text style={st.sheetTitle}>새 그룹 레슨 슬롯</Text>

              {/* 날짜 */}
              <Text style={st.fieldLabel}>날짜</Text>
              <TextInput
                style={st.input}
                value={date}
                onChangeText={setDate}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={MUTED}
                keyboardType="numbers-and-punctuation"
              />

              {/* 시간 */}
              <Text style={st.fieldLabel}>시간</Text>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginBottom: 12 }}>
                {/* 시작 */}
                <TouchableOpacity style={st.timePicker} onPress={() => { setShOpen(p => !p); setSmOpen(false); setEhOpen(false); setEmOpen(false); }}>
                  <Text style={st.timePickerText}>{startHour}시</Text>
                  <Ionicons name="chevron-down" size={14} color={MUTED} />
                </TouchableOpacity>
                <TouchableOpacity style={st.timePicker} onPress={() => { setSmOpen(p => !p); setShOpen(false); setEhOpen(false); setEmOpen(false); }}>
                  <Text style={st.timePickerText}>{startMin}분</Text>
                  <Ionicons name="chevron-down" size={14} color={MUTED} />
                </TouchableOpacity>
                <Text style={{ color: MUTED, fontSize: 14 }}>~</Text>
                <TouchableOpacity style={st.timePicker} onPress={() => { setEhOpen(p => !p); setShOpen(false); setSmOpen(false); setEmOpen(false); }}>
                  <Text style={st.timePickerText}>{endHour}시</Text>
                  <Ionicons name="chevron-down" size={14} color={MUTED} />
                </TouchableOpacity>
                <TouchableOpacity style={st.timePicker} onPress={() => { setEmOpen(p => !p); setShOpen(false); setSmOpen(false); setEhOpen(false); }}>
                  <Text style={st.timePickerText}>{endMin}분</Text>
                  <Ionicons name="chevron-down" size={14} color={MUTED} />
                </TouchableOpacity>
              </View>
              {shOpen && <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }} contentContainerStyle={{ gap: 6, paddingHorizontal: 4 }}>
                {HOURS.map(h => <TouchableOpacity key={h} style={[st.pickerChip, startHour === h && st.pickerChipActive]} onPress={() => { setStartHour(h); setShOpen(false); }}><Text style={[st.pickerChipText, startHour === h && st.pickerChipTextActive]}>{h}</Text></TouchableOpacity>)}
              </ScrollView>}
              {smOpen && <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }} contentContainerStyle={{ gap: 6, paddingHorizontal: 4 }}>
                {MINUTES.map(m => <TouchableOpacity key={m} style={[st.pickerChip, startMin === m && st.pickerChipActive]} onPress={() => { setStartMin(m); setSmOpen(false); }}><Text style={[st.pickerChipText, startMin === m && st.pickerChipTextActive]}>{m}</Text></TouchableOpacity>)}
              </ScrollView>}
              {ehOpen && <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }} contentContainerStyle={{ gap: 6, paddingHorizontal: 4 }}>
                {HOURS.map(h => <TouchableOpacity key={h} style={[st.pickerChip, endHour === h && st.pickerChipActive]} onPress={() => { setEndHour(h); setEhOpen(false); }}><Text style={[st.pickerChipText, endHour === h && st.pickerChipTextActive]}>{h}</Text></TouchableOpacity>)}
              </ScrollView>}
              {emOpen && <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }} contentContainerStyle={{ gap: 6, paddingHorizontal: 4 }}>
                {MINUTES.map(m => <TouchableOpacity key={m} style={[st.pickerChip, endMin === m && st.pickerChipActive]} onPress={() => { setEndMin(m); setEmOpen(false); }}><Text style={[st.pickerChipText, endMin === m && st.pickerChipTextActive]}>{m}</Text></TouchableOpacity>)}
              </ScrollView>}

              {/* 레벨 */}
              <Text style={st.fieldLabel}>레벨</Text>
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
                {LEVEL_OPTIONS.map(opt => (
                  <TouchableOpacity
                    key={opt.key}
                    style={[st.levelBtn, { borderColor: opt.color, backgroundColor: level === opt.key ? opt.color : opt.color + '15' }]}
                    onPress={() => setLevel(opt.key)}
                  >
                    <Text style={{ fontSize: 14, fontWeight: '700', color: level === opt.key ? '#fff' : opt.color }}>{opt.label}</Text>
                    <Text style={{ fontSize: 11, color: level === opt.key ? 'rgba(255,255,255,0.8)' : MUTED }}>{opt.desc}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              {/* 최대 인원 */}
              <Text style={st.fieldLabel}>최대 인원</Text>
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
                {CAPACITY_OPTIONS.map(n => (
                  <TouchableOpacity
                    key={n}
                    style={[st.capBtn, capacity === n && st.capBtnActive]}
                    onPress={() => setCapacity(n)}
                  >
                    <Text style={[st.capBtnText, capacity === n && st.capBtnTextActive]}>{n}명</Text>
                  </TouchableOpacity>
                ))}
              </View>

              {/* 장소 (선택) */}
              <Text style={st.fieldLabel}>장소 (선택)</Text>
              <TextInput
                style={[st.input, { marginBottom: 12 }]}
                value={location}
                onChangeText={setLocation}
                placeholder="예: Amy & Abby 1코트"
                placeholderTextColor={MUTED}
              />

              {/* 제목 (선택) */}
              <Text style={st.fieldLabel}>슬롯 제목 (선택)</Text>
              <TextInput
                style={[st.input, { marginBottom: 20 }]}
                value={title}
                onChangeText={setTitle}
                placeholder="예: 2:1 초급 그룹 레슨"
                placeholderTextColor={MUTED}
              />

              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity style={[st.btn, { flex: 1, backgroundColor: '#F0EDE8' }]} onPress={() => setAddModal(false)}>
                  <Text style={[st.btnText, { color: TERRA }]}>취소</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[st.btn, { flex: 2 }]} onPress={handleSave} disabled={saving}>
                  {saving ? <ActivityIndicator color="#fff" /> : <Text style={st.btnText}>슬롯 등록</Text>}
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  section: { paddingHorizontal: 20, paddingTop: 20 },
  sectionTitle: { fontSize: 15, fontWeight: '800', color: TEXT, marginBottom: 12 },
  card: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: CARD, borderRadius: 16,
    marginBottom: 10, overflow: 'hidden',
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.07, shadowRadius: 4, elevation: 2,
  },
  cardBorder: { width: 4, alignSelf: 'stretch' },
  cardBody: { flex: 1, padding: 14 },
  badge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  slotDate: { fontSize: 14, fontWeight: '700', color: TEXT },
  slotTitle: { fontSize: 13, fontWeight: '600', color: TEXT, marginTop: 2 },
  slotMeta: { fontSize: 12, color: MUTED },
  empty: { alignItems: 'center', paddingVertical: 40, gap: 8 },
  emptyText: { fontSize: 14, color: MUTED },
  pastToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, padding: 16 },
  pastToggleText: { fontSize: 13, fontWeight: '600', color: MUTED },
  fab: {
    position: 'absolute', right: 20,
    width: 56, height: 56, borderRadius: 28,
    justifyContent: 'center', alignItems: 'center',
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.25, shadowRadius: 8, elevation: 8,
  },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    backgroundColor: CARD, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    padding: 20, maxHeight: '90%',
  },
  sheetHandle: { width: 40, height: 4, backgroundColor: BORDER, borderRadius: 2, alignSelf: 'center', marginBottom: 16 },
  sheetTitle: { fontSize: 18, fontWeight: '800', color: TEXT, marginBottom: 20 },
  fieldLabel: { fontSize: 13, fontWeight: '700', color: MUTED, marginBottom: 6 },
  input: {
    backgroundColor: '#F4EDE6', borderRadius: Radius.md,
    padding: 12, fontSize: 15, color: TEXT,
    borderWidth: 1, borderColor: BORDER, marginBottom: 12,
  },
  timePicker: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: '#F4EDE6', borderRadius: Radius.md,
    paddingHorizontal: 12, paddingVertical: 10,
    borderWidth: 1, borderColor: BORDER,
  },
  timePickerText: { fontSize: 15, fontWeight: '600', color: TEXT },
  pickerChip: {
    paddingHorizontal: 14, paddingVertical: 8,
    borderRadius: Radius.full, backgroundColor: '#F4EDE6',
    borderWidth: 1, borderColor: BORDER,
  },
  pickerChipActive: { backgroundColor: TERRA, borderColor: TERRA },
  pickerChipText: { fontSize: 14, fontWeight: '600', color: TEXT },
  pickerChipTextActive: { color: '#fff' },
  levelBtn: {
    flex: 1, alignItems: 'center', paddingVertical: 10,
    borderRadius: Radius.md, borderWidth: 1.5, gap: 2,
  },
  capBtn: {
    paddingHorizontal: 14, paddingVertical: 10,
    borderRadius: Radius.full, backgroundColor: '#F4EDE6',
    borderWidth: 1, borderColor: BORDER,
  },
  capBtnActive: { backgroundColor: TERRA, borderColor: TERRA },
  capBtnText: { fontSize: 14, fontWeight: '600', color: TEXT },
  capBtnTextActive: { color: '#fff' },
  btn: {
    backgroundColor: TERRA, borderRadius: Radius.md,
    paddingVertical: 14, alignItems: 'center',
  },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});
