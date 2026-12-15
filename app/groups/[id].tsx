import { useState, useCallback } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  Alert, Modal, FlatList, ActivityIndicator, TextInput, Pressable,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '../../lib/supabase';
import { Colors } from '../../lib/theme';
import SettingsHeader from '../../components/SettingsHeader';
import { Member } from '../../types';

const DAYS_KR = ['일', '월', '화', '수', '목', '금', '토'];

const LEVEL_BADGE: Record<string, { bg: string; text: string }> = {
  '입문': { bg: '#FBF2EF', text: '#C0755A' },
  '초급': { bg: '#F0E0D6', text: '#A86045' },
  '중급': { bg: '#E4C8B8', text: '#8A4A34' },
  '상급': { bg: '#D4A898', text: '#6B3522' },
  '선수': { bg: '#3E2B22', text: '#F7F0E9' },
};

interface GroupMemberRow {
  id: string;
  member_id: string;
  joined_at: string;
  lesson_package_id: string | null;
  member: Member & { auth_user_id?: string | null };
}

interface UpcomingLesson {
  id: string;
  date: string;
  start_time: string;
  end_time: string;
  memberNames: string[];
}

function toKSTDateStr(d: Date): string {
  const kst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().split('T')[0];
}

function minutesToTime(m: number): string {
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

async function autoExtendSchedule(coachId: string, groupId: string, group: any) {
  if (!group.schedule_days?.length) return;

  // lesson_count 제한이 있으면 현재 총 레슨 수 확인
  let currentCount = 0;
  if (group.lesson_count) {
    const { count } = await supabase.from('lessons').select('id', { count: 'exact', head: true }).eq('group_id', groupId);
    currentCount = count ?? 0;
    if (currentCount >= group.lesson_count) return;
  }

  const { data: lastLesson } = await supabase
    .from('lessons')
    .select('date')
    .eq('group_id', groupId)
    .order('date', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!lastLesson) return;

  const lastDate = new Date(lastLesson.date + 'T12:00:00+09:00');
  const now = new Date();
  const daysUntilLast = Math.floor((lastDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
  if (daysUntilLast > 30) return;

  // 기존 레슨에서 요일별 시작 시간 추론
  const { data: recentLessons } = await supabase
    .from('lessons')
    .select('date, start_time')
    .eq('group_id', groupId)
    .order('date', { ascending: false })
    .limit(50);

  const dayTimesMap: Record<number, string[]> = {};
  for (const lesson of recentLessons ?? []) {
    const dow = new Date(lesson.date + 'T12:00:00+09:00').getDay();
    const timeStr = lesson.start_time.slice(0, 5);
    if (!dayTimesMap[dow]) dayTimesMap[dow] = [];
    if (!dayTimesMap[dow].includes(timeStr)) dayTimesMap[dow].push(timeStr);
  }

  const fromDate = new Date(lastDate);
  fromDate.setDate(fromDate.getDate() + 1);
  const toDate = new Date(fromDate);
  toDate.setDate(toDate.getDate() + 60);

  const days: number[] = group.schedule_days;
  const duration: number = group.duration_minutes ?? 60;

  const lessonsToInsert: any[] = [];
  const cur = new Date(fromDate);
  while (cur <= toDate) {
    const dow = cur.getDay();
    if (days.includes(dow)) {
      const times = dayTimesMap[dow] ?? (group.start_time ? [group.start_time.slice(0, 5)] : []);
      for (const timeStr of times) {
        const [hh, mm] = timeStr.split(':').map(Number);
        const startMin = hh * 60 + mm;
        lessonsToInsert.push({
          coach_id: coachId,
          title: group.name,
          date: toKSTDateStr(cur),
          start_time: timeStr + ':00',
          end_time: minutesToTime(startMin + duration) + ':00',
          group_id: groupId,
          source: 'manual',
        });
      }
    }
    cur.setDate(cur.getDate() + 1);
  }

  if (lessonsToInsert.length === 0) return;

  const dates = [...new Set(lessonsToInsert.map((l: any) => l.date))];
  const { data: existing } = await supabase.from('lessons').select('date, start_time').eq('group_id', groupId).in('date', dates);
  const existingSet = new Set((existing ?? []).map((l: any) => `${l.date}_${l.start_time}`));
  let filtered = lessonsToInsert.filter((l: any) => !existingSet.has(`${l.date}_${l.start_time}`));

  // lesson_count 남은 횟수만큼만 생성
  if (group.lesson_count) {
    const remaining = group.lesson_count - currentCount;
    filtered = filtered.slice(0, remaining);
  }

  if (filtered.length === 0) return;

  const { data: insertedLessons } = await supabase.from('lessons').insert(filtered).select('id');
  if (!insertedLessons) return;

  const { data: classMembers } = await supabase.from('kids_class_members').select('member_id').eq('class_id', groupId).eq('is_active', true);
  const memberIds = (classMembers ?? []).map((m: any) => m.member_id);
  if (memberIds.length === 0) return;

  const lmRows: any[] = [];
  for (const lesson of insertedLessons) {
    for (const memberId of memberIds) {
      lmRows.push({ lesson_id: lesson.id, member_id: memberId });
    }
  }
  if (lmRows.length > 0) await supabase.from('lesson_members').insert(lmRows);
}

export default function GroupDetailScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();

  const [loading, setLoading] = useState(true);
  const [group, setGroup] = useState<any>(null);
  const [groupMembers, setGroupMembers] = useState<GroupMemberRow[]>([]);
  const [upcomingLessons, setUpcomingLessons] = useState<UpcomingLesson[]>([]);

  const [addModal, setAddModal] = useState(false);
  const [allMembers, setAllMembers] = useState<Member[]>([]);
  const [memberSearch, setMemberSearch] = useState('');
  const [selectedToAdd, setSelectedToAdd] = useState<string[]>([]);
  const [addingSaving, setAddingSaving] = useState(false);

  const [lessonPackages, setLessonPackages] = useState<any[]>([]);
  const [packageModal, setPackageModal] = useState(false);
  const [editingGmId, setEditingGmId] = useState<string | null>(null);
  const [editingGmPackageId, setEditingGmPackageId] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    loadAll();
  }, [id]));

  async function loadAll() {
    setLoading(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }

    const [groupRes, membersRes, pkgsRes] = await Promise.all([
      supabase.from('kids_classes').select('*').eq('id', id).eq('coach_id', user.id).maybeSingle(),
      supabase.from('kids_class_members').select('id, member_id, joined_at, lesson_package_id, member:members(id, name, level, phone, auth_user_id, is_active)').eq('class_id', id).eq('is_active', true).order('joined_at'),
      supabase.from('lesson_packages').select('id, title, total_credits, duration_minutes, price').eq('coach_id', user.id).order('created_at', { ascending: false }),
    ]);
    setLessonPackages(pkgsRes.data ?? []);

    if (groupRes.error || !groupRes.data) {
      Alert.alert('오류', '그룹 정보를 불러오지 못했어요.');
      router.back();
      return;
    }

    setGroup(groupRes.data);
    setGroupMembers((membersRes.data ?? []) as any);

    // 60일 자동 연장 (정기 스케줄이 있는 그룹만)
    if (groupRes.data.schedule_days?.length) {
      try { await autoExtendSchedule(user.id, id, groupRes.data); } catch {}
    }

    // 예정 레슨 조회
    const lessonsRes = await supabase.from('lessons').select('id, date, start_time, end_time').eq('group_id', id).gte('date', toKSTDateStr(new Date())).order('date').order('start_time').limit(10);
    const lessons = lessonsRes.data ?? [];
    if (lessons.length > 0) {
      const lessonIds = lessons.map((l: any) => l.id);
      const { data: lm } = await supabase.from('lesson_members').select('lesson_id, member:members(name)').in('lesson_id', lessonIds);
      const nameMap = new Map<string, string[]>();
      for (const row of lm ?? []) {
        const n = (row.member as any)?.name;
        if (!n) continue;
        if (!nameMap.has(row.lesson_id)) nameMap.set(row.lesson_id, []);
        nameMap.get(row.lesson_id)!.push(n);
      }
      setUpcomingLessons(lessons.map((l: any) => ({ ...l, memberNames: nameMap.get(l.id) ?? [] })));
    } else {
      setUpcomingLessons([]);
    }

    setLoading(false);
  }

  async function openAddMembersModal() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const existing = new Set(groupMembers.map(gm => gm.member_id));
    const { data } = await supabase.from('members').select('id, name, level, phone').eq('coach_id', user.id).eq('is_active', true).order('name');
    setAllMembers((data ?? []).filter((m: any) => !existing.has(m.id)) as Member[]);
    setSelectedToAdd([]);
    setMemberSearch('');
    setAddModal(true);
  }

  async function handleAddMembers() {
    if (selectedToAdd.length === 0) return;
    setAddingSaving(true);
    const rows = selectedToAdd.map(memberId => ({
      class_id: id,
      member_id: memberId,
      joined_at: toKSTDateStr(new Date()),
      is_active: true,
    }));
    const { error } = await supabase.from('kids_class_members').insert(rows);
    if (error) { setAddingSaving(false); Alert.alert('오류', '회원 추가에 실패했어요.'); return; }

    // 미래 레슨에 lesson_members 동기화
    const today = toKSTDateStr(new Date());
    const { data: futureLessons } = await supabase.from('lessons').select('id').eq('group_id', id).gte('date', today);
    if (futureLessons && futureLessons.length > 0) {
      const lessonIds = futureLessons.map((l: any) => l.id);
      const { data: existing } = await supabase.from('lesson_members').select('lesson_id, member_id').in('lesson_id', lessonIds).in('member_id', selectedToAdd);
      const existingSet = new Set((existing ?? []).map((e: any) => `${e.lesson_id}_${e.member_id}`));
      const lmRows: any[] = [];
      for (const lesson of futureLessons) {
        for (const memberId of selectedToAdd) {
          if (!existingSet.has(`${lesson.id}_${memberId}`)) {
            lmRows.push({ lesson_id: lesson.id, member_id: memberId });
          }
        }
      }
      if (lmRows.length > 0) await supabase.from('lesson_members').insert(lmRows);
    }

    setAddingSaving(false);
    setAddModal(false);
    loadAll();
  }

  function openPackagePicker(gmId: string, currentPackageId: string | null) {
    setEditingGmId(gmId);
    setEditingGmPackageId(currentPackageId);
    setPackageModal(true);
  }

  async function handleAssignPackage(packageId: string | null) {
    if (!editingGmId) return;
    await supabase.from('kids_class_members').update({ lesson_package_id: packageId }).eq('id', editingGmId);
    setPackageModal(false);
    setEditingGmId(null);
    setEditingGmPackageId(null);
    loadAll();
  }

  async function handleRemoveMember(gmId: string, memberName: string) {
    Alert.alert(
      '그룹에서 제외',
      `${memberName}님을 그룹에서 제외할까요?\n기존 레슨 기록은 보존됩니다.`,
      [
        { text: '취소', style: 'cancel' },
        {
          text: '제외', style: 'destructive',
          onPress: async () => {
            await supabase.from('kids_class_members').update({ is_active: false }).eq('id', gmId);
            loadAll();
          },
        },
      ]
    );
  }

  async function handleDeleteGroup() {
    Alert.alert(
      '그룹 삭제',
      `'${group?.name}' 그룹을 삭제할까요?\n기존 회원 및 레슨 기록은 보존됩니다.`,
      [
        { text: '취소', style: 'cancel' },
        {
          text: '삭제', style: 'destructive',
          onPress: async () => {
            await supabase.from('kids_classes').update({ is_active: false }).eq('id', id);
            router.back();
          },
        },
      ]
    );
  }

  if (loading) {
    return (
      <View style={styles.container}>
        <SettingsHeader title="그룹 상세" />
        <ActivityIndicator style={{ marginTop: 40 }} color={Colors.primary} />
      </View>
    );
  }

  if (!group) return null;

  const scheduleDays: number[] = group.schedule_days ?? [];
  const startTime: string | null = group.start_time ? group.start_time.slice(0, 5) : null;
  const scheduleStr = scheduleDays.length > 0
    ? scheduleDays.map((d: number) => DAYS_KR[d]).join('·') + (startTime ? ` ${startTime}` : '')
    : '일정 미설정';

  return (
    <View style={styles.container}>
      <SettingsHeader title={group.name} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}>

        {/* 그룹 정보 카드 */}
        <View style={styles.infoCard}>
          <View style={styles.infoRow}>
            <Ionicons name="people" size={18} color={Colors.primary} />
            <Text style={styles.infoLabel}>등록 인원</Text>
            <Text style={styles.infoValue}>
              {groupMembers.length}명{group.max_members ? ` / ${group.max_members}명` : ''}
            </Text>
          </View>
          <View style={styles.infoRow}>
            <Ionicons name="calendar" size={18} color={Colors.primary} />
            <Text style={styles.infoLabel}>수업 일정</Text>
            <Text style={styles.infoValue}>{scheduleStr}</Text>
          </View>
          {group.duration_minutes && (
            <View style={styles.infoRow}>
              <Ionicons name="time" size={18} color={Colors.primary} />
              <Text style={styles.infoLabel}>레슨 시간</Text>
              <Text style={styles.infoValue}>{group.duration_minutes}분</Text>
            </View>
          )}
          <View style={styles.actionRow}>
            <TouchableOpacity
              style={styles.editBtn}
              onPress={() => router.push(`/groups/new?groupId=${id}` as any)}
            >
              <Ionicons name="pencil-outline" size={15} color={Colors.primary} />
              <Text style={styles.editBtnText}>그룹 수정</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.deleteBtn} onPress={handleDeleteGroup}>
              <Ionicons name="trash-outline" size={15} color={Colors.destructive} />
              <Text style={styles.deleteBtnText}>삭제</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* 멤버 목록 */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>그룹 회원 ({groupMembers.length}명)</Text>
            <TouchableOpacity style={styles.addMemberBtn} onPress={openAddMembersModal}>
              <Ionicons name="person-add-outline" size={16} color={Colors.primary} />
              <Text style={styles.addMemberText}>회원 추가</Text>
            </TouchableOpacity>
          </View>

          {groupMembers.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="people-outline" size={36} color="#C4B49E" />
              <Text style={styles.emptyText}>등록된 회원이 없습니다</Text>
              <Text style={styles.emptySubText}>회원 추가 버튼으로 그룹에 회원을 배정하세요</Text>
            </View>
          ) : (
            <View style={styles.memberList}>
              {groupMembers.map((gm, index) => {
                const member = gm.member;
                if (!member) return null;
                const badge = LEVEL_BADGE[member.level] ?? LEVEL_BADGE['입문'];
                const isFirst = index === 0;
                const isLast = index === groupMembers.length - 1;
                const hasParentConnection = !!(member as any).auth_user_id;
                return (
                  <TouchableOpacity
                    key={gm.id}
                    style={[
                      styles.memberRow,
                      isFirst && styles.memberRowFirst,
                      isLast && styles.memberRowLast,
                      !isLast && styles.memberRowDivider,
                    ]}
                    onPress={() => router.push(`/members/${member.id}` as any)}
                    activeOpacity={0.7}
                  >
                    <View style={[styles.memberAvatar, { backgroundColor: badge.bg }]}>
                      <Text style={[styles.memberAvatarText, { color: badge.text }]}>{member.name.slice(0, 1)}</Text>
                    </View>
                    <View style={styles.memberInfo}>
                      <View style={styles.memberNameRow}>
                        <Text style={styles.memberName}>{member.name}</Text>
                        <View style={[styles.levelBadge, { backgroundColor: badge.bg }]}>
                          <Text style={[styles.levelText, { color: badge.text }]}>{member.level}</Text>
                        </View>
                        {hasParentConnection ? (
                          <View style={styles.connectedBadge}>
                            <Ionicons name="checkmark-circle" size={12} color="#22C55E" />
                            <Text style={styles.connectedText}>앱 연결</Text>
                          </View>
                        ) : (
                          <View style={styles.disconnectedBadge}>
                            <Ionicons name="ellipse-outline" size={12} color="#C4B49E" />
                            <Text style={styles.disconnectedText}>미연결</Text>
                          </View>
                        )}
                      </View>
                      <Text style={styles.memberPhone}>{member.phone}</Text>
                    </View>
                    <TouchableOpacity
                      style={styles.packageBtn}
                      onPress={() => openPackagePicker(gm.id, gm.lesson_package_id)}
                    >
                      {gm.lesson_package_id ? (
                        <Text style={styles.packageBtnText} numberOfLines={1}>
                          {lessonPackages.find(p => p.id === gm.lesson_package_id)?.title ?? '레슨권'}
                        </Text>
                      ) : (
                        <Text style={styles.packageBtnEmpty}>레슨권</Text>
                      )}
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.removeBtn}
                      onPress={() => handleRemoveMember(gm.id, member.name)}
                    >
                      <Ionicons name="close-circle-outline" size={20} color="#C4B49E" />
                    </TouchableOpacity>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}
        </View>

        {/* 예정 스케줄 */}
        {upcomingLessons.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>예정 수업</Text>
            <View style={styles.memberList}>
              {upcomingLessons.map((lesson, index) => {
                const d = new Date(lesson.date + 'T00:00:00');
                const dateStr = d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
                const isFirst = index === 0;
                const isLast = index === upcomingLessons.length - 1;
                return (
                  <TouchableOpacity
                    key={lesson.id}
                    style={[
                      styles.lessonRow,
                      isFirst && styles.memberRowFirst,
                      isLast && styles.memberRowLast,
                      !isLast && styles.memberRowDivider,
                    ]}
                    onPress={() => router.push(`/lessons/${lesson.id}` as any)}
                    activeOpacity={0.7}
                  >
                    <View style={styles.lessonDateBox}>
                      <Text style={styles.lessonMonth}>{d.getMonth() + 1}월</Text>
                      <Text style={styles.lessonDay}>{d.getDate()}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.lessonDateStr}>{dateStr}</Text>
                      <Text style={styles.lessonTime}>{lesson.start_time.slice(0, 5)} – {lesson.end_time.slice(0, 5)}</Text>
                    </View>
                    <Ionicons name="chevron-forward" size={16} color="#C4B49E" />
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}
      </ScrollView>

      {/* 회원 추가 모달 */}
      <Modal visible={addModal} transparent animationType="slide" onRequestClose={() => setAddModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>회원 추가</Text>
              <TouchableOpacity onPress={() => setAddModal(false)}>
                <Ionicons name="close" size={22} color={Colors.mutedFg} />
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.searchInput}
              placeholder="이름 검색..."
              placeholderTextColor={Colors.placeholder}
              value={memberSearch}
              onChangeText={setMemberSearch}
            />
            <FlatList
              data={allMembers.filter(m => m.name.includes(memberSearch))}
              keyExtractor={item => item.id}
              style={{ maxHeight: 320 }}
              renderItem={({ item }) => {
                const selected = selectedToAdd.includes(item.id);
                const badge = LEVEL_BADGE[item.level] ?? LEVEL_BADGE['입문'];
                return (
                  <TouchableOpacity
                    style={[styles.modalMemberRow, selected && styles.modalMemberRowSelected]}
                    onPress={() => setSelectedToAdd(prev => selected ? prev.filter(x => x !== item.id) : [...prev, item.id])}
                  >
                    <View style={[styles.memberAvatar, { backgroundColor: badge.bg, width: 36, height: 36, borderRadius: 18 }]}>
                      <Text style={[styles.memberAvatarText, { color: badge.text, fontSize: 14 }]}>{item.name.slice(0, 1)}</Text>
                    </View>
                    <Text style={styles.modalMemberName}>{item.name}</Text>
                    {selected && <Ionicons name="checkmark-circle" size={20} color={Colors.primary} />}
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={<Text style={styles.emptyText}>추가할 회원이 없습니다</Text>}
            />
            <View style={styles.modalBtnRow}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setAddModal(false)}>
                <Text style={styles.modalCancelText}>취소</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalConfirmBtn, (selectedToAdd.length === 0 || addingSaving) && { opacity: 0.5 }]}
                onPress={handleAddMembers}
                disabled={selectedToAdd.length === 0 || addingSaving}
              >
                {addingSaving
                  ? <ActivityIndicator color="#fff" size="small" />
                  : <Text style={styles.modalConfirmText}>{selectedToAdd.length}명 추가</Text>
                }
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* 레슨권 선택 모달 */}
      <Modal visible={packageModal} transparent animationType="slide" onRequestClose={() => setPackageModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>레슨권 선택</Text>
              <TouchableOpacity onPress={() => setPackageModal(false)}>
                <Ionicons name="close" size={22} color={Colors.mutedFg} />
              </TouchableOpacity>
            </View>
            <FlatList
              data={lessonPackages}
              keyExtractor={item => item.id}
              style={{ maxHeight: 320 }}
              ListHeaderComponent={
                <TouchableOpacity
                  style={[styles.modalMemberRow, !editingGmPackageId && styles.modalMemberRowSelected]}
                  onPress={() => handleAssignPackage(null)}
                >
                  <Ionicons name="close-circle-outline" size={20} color={Colors.mutedFg} />
                  <Text style={[styles.modalMemberName, { color: Colors.mutedFg }]}>레슨권 없음</Text>
                  {!editingGmPackageId && <Ionicons name="checkmark-circle" size={20} color={Colors.primary} />}
                </TouchableOpacity>
              }
              renderItem={({ item }) => {
                const isSelected = item.id === editingGmPackageId;
                return (
                  <TouchableOpacity
                    style={[styles.modalMemberRow, isSelected && styles.modalMemberRowSelected]}
                    onPress={() => handleAssignPackage(item.id)}
                  >
                    <Ionicons name="card-outline" size={20} color={Colors.primary} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.modalMemberName}>{item.title}</Text>
                      <Text style={{ fontSize: 12, color: Colors.mutedFg }}>
                        {item.total_credits}회 · {item.duration_minutes}분 · {item.price?.toLocaleString()}원
                      </Text>
                    </View>
                    {isSelected && <Ionicons name="checkmark-circle" size={20} color={Colors.primary} />}
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <Text style={[styles.emptyText, { padding: 20 }]}>등록된 레슨권이 없어요</Text>
              }
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F7F0E9' },

  infoCard: {
    backgroundColor: '#fff',
    marginHorizontal: 16, marginTop: 12, marginBottom: 8,
    borderRadius: 18, padding: 16,
    borderWidth: 1, borderColor: '#EDE0D4',
  },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  infoLabel: { fontSize: 14, color: '#8B7355', flex: 1 },
  infoValue: { fontSize: 14, fontWeight: '600', color: '#3E2B22' },
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#EDE0D4' },
  editBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10,
    backgroundColor: '#FBF2EF', borderWidth: 1, borderColor: '#EDE0D4',
  },
  editBtnText: { fontSize: 13, color: Colors.primary, fontWeight: '600' },
  deleteBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10,
    backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA',
  },
  deleteBtnText: { fontSize: 13, color: Colors.destructive, fontWeight: '600' },

  section: { marginHorizontal: 16, marginBottom: 16 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: '#3E2B22' },
  addMemberBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10,
    backgroundColor: '#FBF2EF', borderWidth: 1, borderColor: '#EDE0D4',
  },
  addMemberText: { fontSize: 13, color: Colors.primary, fontWeight: '600' },

  memberList: { borderRadius: 18, overflow: 'hidden' },
  memberRow: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#fff', paddingHorizontal: 16, paddingVertical: 12,
  },
  memberRowFirst: { borderTopLeftRadius: 18, borderTopRightRadius: 18 },
  memberRowLast: { borderBottomLeftRadius: 18, borderBottomRightRadius: 18 },
  memberRowDivider: { borderBottomWidth: 1, borderBottomColor: '#EDE0D4' },
  memberAvatar: { width: 40, height: 40, borderRadius: 20, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
  memberAvatarText: { fontSize: 15, fontWeight: '700' },
  memberInfo: { flex: 1 },
  memberNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
  memberName: { fontSize: 15, fontWeight: '700', color: '#3E2B22' },
  levelBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
  levelText: { fontSize: 11, fontWeight: '600' },
  connectedBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#ECFDF5', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  connectedText: { fontSize: 11, color: '#22C55E', fontWeight: '600' },
  disconnectedBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#F9F9F9', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  disconnectedText: { fontSize: 11, color: '#C4B49E', fontWeight: '600' },
  memberPhone: { fontSize: 12, color: '#8B7355' },
  packageBtn: {
    marginRight: 8, paddingHorizontal: 8, paddingVertical: 4,
    borderRadius: 8, borderWidth: 1, borderColor: '#EDE0D4',
    backgroundColor: '#FBF2EF', maxWidth: 80,
  },
  packageBtnText: { fontSize: 11, fontWeight: '600', color: Colors.primary },
  packageBtnEmpty: { fontSize: 11, color: '#C4B49E' },
  removeBtn: { padding: 4 },

  lessonRow: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#fff', paddingHorizontal: 16, paddingVertical: 12,
  },
  lessonDateBox: { width: 40, alignItems: 'center', marginRight: 12 },
  lessonMonth: { fontSize: 10, color: '#8B7355', fontWeight: '600' },
  lessonDay: { fontSize: 20, fontWeight: '800', color: '#3E2B22', lineHeight: 24 },
  lessonDateStr: { fontSize: 14, fontWeight: '600', color: '#3E2B22' },
  lessonTime: { fontSize: 12, color: '#8B7355', marginTop: 2 },

  empty: { alignItems: 'center', paddingVertical: 32, backgroundColor: '#fff', borderRadius: 18 },
  emptyText: { fontSize: 15, color: '#C4B49E', fontWeight: '500', marginTop: 10 },
  emptySubText: { fontSize: 13, color: '#C4B49E', marginTop: 4, textAlign: 'center', paddingHorizontal: 20 },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 36 },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#EDE0D4' },
  modalTitle: { fontSize: 16, fontWeight: '700', color: '#3E2B22' },
  searchInput: { margin: 16, marginBottom: 8, padding: 12, backgroundColor: '#F7F0E9', borderRadius: 10, fontSize: 14, color: '#3E2B22', borderWidth: 1, borderColor: '#EDE0D4' },
  modalMemberRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, gap: 12 },
  modalMemberRowSelected: { backgroundColor: '#FBF2EF' },
  modalMemberName: { flex: 1, fontSize: 15, fontWeight: '600', color: '#3E2B22' },
  modalBtnRow: { flexDirection: 'row', gap: 10, margin: 16, marginTop: 12 },
  modalCancelBtn: { flex: 1, alignItems: 'center', paddingVertical: 13, borderRadius: 12, backgroundColor: '#F7F0E9', borderWidth: 1, borderColor: '#EDE0D4' },
  modalCancelText: { fontSize: 14, fontWeight: '700', color: '#8B7355' },
  modalConfirmBtn: { flex: 2, alignItems: 'center', paddingVertical: 13, borderRadius: 12, backgroundColor: '#C0755A' },
  modalConfirmText: { fontSize: 14, fontWeight: '700', color: '#fff' },
});
