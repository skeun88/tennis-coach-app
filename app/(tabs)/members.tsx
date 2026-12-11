import { useEffect, useRef, useState, useCallback } from 'react';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity,
  TextInput, ScrollView, Alert, Animated,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '../../lib/supabase';
import { Member, MemberLevel, Group } from '../../types';
import { Colors } from '../../lib/theme';
import TerracottaRefreshControl from '../../components/TerracottaRefreshControl';
import SkeletonBox from '../../components/SkeletonBox';
import { FLOATING_TAB_BAR_SPACE } from '../../components/GlassTabBar';

interface MemberWithUnread extends Member {
  unread_count?: number;
  last_message_at?: string;
}

type FilterType = '전체' | '활성' | '체험' | '미납' | '만료예정';
type ViewMode = '개인' | '그룹';

const FILTERS: FilterType[] = ['전체', '활성', '체험', '미납', '만료예정'];
const DAYS_KR = ['일', '월', '화', '수', '목', '금', '토'];

const LEVEL_BADGE: Record<string, { bg: string; text: string }> = {
  '입문': { bg: '#FBF2EF', text: '#C0755A' },
  '초급': { bg: '#F0E0D6', text: '#A86045' },
  '중급': { bg: '#E4C8B8', text: '#8A4A34' },
  '상급': { bg: '#D4A898', text: '#6B3522' },
  '선수': { bg: '#3E2B22', text: '#F7F0E9' },
};

export default function MembersScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [viewMode, setViewMode] = useState<ViewMode>('개인');

  // 개인회원 상태
  const [members, setMembers] = useState<MemberWithUnread[]>([]);
  const [filtered, setFiltered] = useState<MemberWithUnread[]>([]);
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<FilterType>('활성');
  const [packageCount, setPackageCount] = useState(0);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const contentOpacity = useRef(new Animated.Value(0)).current;

  // 그룹 상태
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [groupRefreshing, setGroupRefreshing] = useState(false);

  async function loadMembers() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const currentUserId = user.id;
    let query = supabase.from('members').select('*').eq('coach_id', user.id).order('name');
    if (filter !== '전체') query = query.eq('is_active', true);
    const { data: rawMembers, error } = await query;
    if (error) { console.error('[회원] 목록 조회 실패:', error); if (!initialLoaded) setLoadError(true); return false; }
    if (!rawMembers) { setMembers([]); setInitialLoaded(true); return; }
    const { data: { user: nowUser } } = await supabase.auth.getUser();
    if (nowUser?.id !== currentUserId) return;

    const { data: unreadData } = await supabase
      .from('messages')
      .select('member_id, created_at')
      .eq('coach_id', user.id)
      .eq('sender_type', 'member')
      .is('read_at', null);

    const { data: lastMsgData } = await supabase
      .from('messages')
      .select('member_id, created_at')
      .eq('coach_id', user.id)
      .order('created_at', { ascending: false });

    const unreadMap: Record<string, number> = {};
    for (const row of (unreadData ?? [])) {
      unreadMap[row.member_id] = (unreadMap[row.member_id] ?? 0) + 1;
    }
    const lastMsgMap: Record<string, string> = {};
    for (const row of (lastMsgData ?? [])) {
      if (!lastMsgMap[row.member_id]) lastMsgMap[row.member_id] = row.created_at;
    }

    const enriched: MemberWithUnread[] = rawMembers.map(m => ({
      ...m,
      unread_count: unreadMap[m.id] ?? 0,
      last_message_at: lastMsgMap[m.id] ?? null,
    }));

    enriched.sort((a, b) => {
      const aUnread = (a.unread_count ?? 0) > 0;
      const bUnread = (b.unread_count ?? 0) > 0;
      if (aUnread !== bUnread) return aUnread ? -1 : 1;
      if (a.last_message_at && b.last_message_at) return b.last_message_at.localeCompare(a.last_message_at);
      if (a.last_message_at) return -1;
      if (b.last_message_at) return 1;
      return a.name.localeCompare(b.name);
    });

    setMembers(enriched);
    setInitialLoaded(true);
    setLoadError(false);
  }

  async function loadPackageCount() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { count } = await supabase
      .from('lesson_packages')
      .select('id', { count: 'exact', head: true })
      .eq('coach_id', user.id)
      .eq('is_active', true);
    setPackageCount(count ?? 0);
  }

  async function loadGroups() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data, error } = await supabase
      .from('kids_classes')
      .select('*, kids_class_members(id)')
      .eq('coach_id', user.id)
      .eq('is_active', true)
      .order('name');
    if (error) { console.error('[그룹] 목록 조회 실패:', error); return false; }
    const enriched = (data ?? []).map((g: any) => ({
      ...g,
      member_count: (g.kids_class_members ?? []).filter((m: any) => m).length,
    }));
    setGroups(enriched);
    setGroupsLoaded(true);
  }

  useFocusEffect(useCallback(() => {
    loadMembers();
    loadPackageCount();
    loadGroups();
  }, [filter]));

  useEffect(() => {
    const { data: { subscription: authSub } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setInitialLoaded(false);
        setLoadError(false);
        setMembers([]);
        setGroups([]);
        setGroupsLoaded(false);
      }
    });
    return () => authSub.unsubscribe();
  }, []);

  useEffect(() => {
    if (initialLoaded) {
      Animated.timing(contentOpacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
    }
  }, [initialLoaded]);

  useEffect(() => {
    const q = search.toLowerCase();
    let base = members;
    if (filter === '체험') base = members.filter(m => (m as any).is_trial);
    else if (filter === '미납') base = members.filter(m => !(m as any).is_trial && (m.remaining_credits ?? 0) === 0);
    else if (filter === '만료예정') base = members.filter(m => !(m as any).is_trial && (m.remaining_credits ?? 0) > 0 && (m.remaining_credits ?? 0) <= 2);
    setFiltered(q ? base.filter(m => m.name.toLowerCase().includes(q) || m.phone.includes(q)) : base);
  }, [search, members, filter]);

  if (!initialLoaded) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <View style={styles.header}>
          <View>
            <SkeletonBox width={80} height={28} borderRadius={8} style={{ marginBottom: 6 }} />
            <SkeletonBox width={60} height={14} borderRadius={6} />
          </View>
        </View>
        {loadError ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
            <Text style={{ fontSize: 15, color: '#8B7355', fontWeight: '500' }}>정보를 불러오지 못했어요</Text>
            <TouchableOpacity
              style={{ backgroundColor: '#C0755A', paddingHorizontal: 20, paddingVertical: 10, borderRadius: 10 }}
              onPress={() => { setLoadError(false); loadMembers(); }}
            >
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 14 }}>다시 시도</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={{ paddingHorizontal: 16, gap: 0 }}>
            {[0, 1, 2, 3, 4].map(i => (
              <View
                key={i}
                style={{
                  flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff',
                  paddingHorizontal: 16, paddingVertical: 14, minHeight: 76,
                  borderTopLeftRadius: i === 0 ? 20 : 0,
                  borderTopRightRadius: i === 0 ? 20 : 0,
                  borderBottomLeftRadius: i === 4 ? 20 : 0,
                  borderBottomRightRadius: i === 4 ? 20 : 0,
                  borderBottomWidth: i < 4 ? 1 : 0, borderBottomColor: '#EDE0D4',
                }}
              >
                <SkeletonBox width={44} height={44} borderRadius={22} style={{ marginRight: 12 }} />
                <View style={{ flex: 1, gap: 8 }}>
                  <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <SkeletonBox width={80} height={16} borderRadius={6} />
                    <SkeletonBox width={36} height={20} borderRadius={6} />
                  </View>
                  <SkeletonBox width={100} height={13} borderRadius={6} />
                </View>
              </View>
            ))}
          </View>
        )}
      </View>
    );
  }

  return (
    <Animated.View style={[styles.container, { paddingTop: insets.top, opacity: contentOpacity }]}>
      {/* 헤더 */}
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle}>회원</Text>
          <Text style={styles.headerSub}>
            {viewMode === '개인' ? `총 ${members.length}명` : `그룹 ${groups.length}개`}
          </Text>
        </View>
        {viewMode === '개인' ? (
          <TouchableOpacity style={styles.registerBtn} onPress={() => router.push('/members/new')}>
            <Ionicons name="person-add" size={18} color="#fff" />
            <Text style={styles.registerBtnText}>회원 등록</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity style={styles.registerBtn} onPress={() => router.push('/groups/new' as any)}>
            <Ionicons name="add" size={18} color="#fff" />
            <Text style={styles.registerBtnText}>그룹 추가</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* 세그먼트 컨트롤 */}
      <View style={styles.segmentWrap}>
        <TouchableOpacity
          style={[styles.segBtn, viewMode === '개인' && styles.segBtnActive]}
          onPress={() => setViewMode('개인')}
        >
          <Ionicons name="person" size={14} color={viewMode === '개인' ? '#fff' : '#8B7355'} />
          <Text style={[styles.segBtnText, viewMode === '개인' && styles.segBtnTextActive]}>개인회원</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.segBtn, viewMode === '그룹' && styles.segBtnActive]}
          onPress={() => setViewMode('그룹')}
        >
          <Ionicons name="people" size={14} color={viewMode === '그룹' ? '#fff' : '#8B7355'} />
          <Text style={[styles.segBtnText, viewMode === '그룹' && styles.segBtnTextActive]}>그룹</Text>
        </TouchableOpacity>
      </View>

      {viewMode === '개인' ? (
        <>
          {/* 레슨권 관리 카드 */}
          <TouchableOpacity
            style={styles.packageCard}
            onPress={() => router.push('/lesson-packages/')}
            activeOpacity={0.85}
          >
            <View style={styles.packageLeft}>
              <View style={styles.packageIconBox}>
                <Ionicons name="card-outline" size={20} color="#C0755A" />
              </View>
              <View>
                <Text style={styles.packageTitle}>레슨권 관리</Text>
                <Text style={styles.packageDesc}>운영 중인 레슨을 등록하고 새로운 문의를 받아보세요</Text>
                <Text style={styles.packageSub}>
                  {packageCount > 0 ? `${packageCount}종 등록` : '등록된 레슨권 없음'}
                </Text>
              </View>
            </View>
            <View style={styles.packageRight}>
              <Text style={styles.packageAction}>관리하기</Text>
              <Ionicons name="chevron-forward" size={15} color="#C0755A" />
            </View>
          </TouchableOpacity>

          {/* 검색 */}
          <View style={styles.searchWrap}>
            <Ionicons name="search" size={16} color="#8B7355" style={{ marginRight: 8 }} />
            <TextInput
              style={styles.searchInput}
              placeholder="이름 또는 전화번호 검색"
              placeholderTextColor="#C4B49E"
              value={search}
              onChangeText={setSearch}
            />
            {search.length > 0 && (
              <TouchableOpacity onPress={() => setSearch('')}>
                <Ionicons name="close-circle" size={16} color="#C4B49E" />
              </TouchableOpacity>
            )}
          </View>

          {/* 필터 칩 */}
          <View style={styles.filterScrollWrap}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              removeClippedSubviews={false}
              contentContainerStyle={styles.filterChips}
            >
              {FILTERS.map(f => (
                <TouchableOpacity
                  key={f}
                  style={[styles.chip, filter === f && styles.chipActive]}
                  onPress={() => setFilter(f)}
                >
                  <Text numberOfLines={1} style={[styles.chipText, filter === f && styles.chipTextActive]}>{f}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>

          {/* 회원 목록 */}
          <FlatList
            data={filtered}
            keyExtractor={item => item.id}
            style={{ flex: 1 }}
            contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + FLOATING_TAB_BAR_SPACE + 24 }]}
            refreshControl={
              <TerracottaRefreshControl
                refreshing={refreshing}
                onRefresh={async () => {
                  setRefreshing(true);
                  try {
                    const ok = await loadMembers();
                    if (ok === false) Alert.alert('새로고침 실패', '네트워크 상태를 확인하고 다시 시도해 주세요.');
                  } catch (e) { Alert.alert('새로고침 실패', '네트워크 상태를 확인하고 다시 시도해 주세요.'); }
                  finally { setRefreshing(false); }
                }}
              />
            }
            ListEmptyComponent={
              <View style={styles.empty}>
                <Ionicons name="people-outline" size={48} color="#C4B49E" />
                <Text style={styles.emptyText}>회원이 없습니다</Text>
              </View>
            }
            renderItem={({ item, index }) => {
              const initials = item.name.slice(0, 1);
              const badge = LEVEL_BADGE[item.level] ?? LEVEL_BADGE['입문'];
              const isFirst = index === 0;
              const isLast = index === filtered.length - 1;
              const hasUnread = (item.unread_count ?? 0) > 0;
              return (
                <TouchableOpacity
                  style={[
                    styles.memberRow,
                    isFirst && styles.memberRowFirst,
                    isLast && styles.memberRowLast,
                    !isLast && styles.memberRowDivider,
                    hasUnread && styles.memberRowUnread,
                  ]}
                  onPress={() => router.push(`/members/${item.id}`)}
                  activeOpacity={0.7}
                >
                  <View style={[styles.memberAvatar, { backgroundColor: badge.bg }]}>
                    <Text style={[styles.memberAvatarText, { color: badge.text }]}>{initials}</Text>
                  </View>
                  <View style={styles.memberInfo}>
                    <View style={styles.memberNameRow}>
                      <Text style={styles.memberName}>{item.name}</Text>
                      <View style={[styles.levelBadge, { backgroundColor: badge.bg }]}>
                        <Text style={[styles.levelText, { color: badge.text }]}>{item.level}</Text>
                      </View>
                      {hasUnread && (
                        <View style={styles.newMsgBadge}>
                          <Ionicons name="chatbubble" size={10} color="#fff" />
                          <Text style={styles.newMsgText}>새 메시지</Text>
                          <View style={styles.newMsgCount}>
                            <Text style={styles.newMsgCountText}>{item.unread_count}</Text>
                          </View>
                        </View>
                      )}
                    </View>
                    <Text style={styles.memberPhone}>{item.phone}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color="#C4B49E" />
                </TouchableOpacity>
              );
            }}
          />
        </>
      ) : (
        /* 그룹 뷰 */
        <FlatList
          data={groups}
          keyExtractor={item => item.id}
          style={{ flex: 1 }}
          contentContainerStyle={[{ paddingHorizontal: 16, paddingTop: 4 }, { paddingBottom: insets.bottom + FLOATING_TAB_BAR_SPACE + 24 }]}
          refreshControl={
            <TerracottaRefreshControl
              refreshing={groupRefreshing}
              onRefresh={async () => {
                setGroupRefreshing(true);
                await loadGroups();
                setGroupRefreshing(false);
              }}
            />
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Ionicons name="people-circle-outline" size={48} color="#C4B49E" />
              <Text style={styles.emptyText}>그룹이 없습니다</Text>
              <Text style={{ fontSize: 13, color: '#C4B49E', marginTop: 4, textAlign: 'center' }}>
                오른쪽 상단 버튼으로 그룹을 추가하세요
              </Text>
            </View>
          }
          renderItem={({ item, index }) => {
            const isFirst = index === 0;
            const isLast = index === groups.length - 1;
            const scheduleDays: number[] = item.schedule_days ?? [];
            const startTime = item.start_time ? item.start_time.slice(0, 5) : null;
            const scheduleStr = scheduleDays.length > 0
              ? scheduleDays.map(d => DAYS_KR[d]).join('·') + (startTime ? ` ${startTime}` : '')
              : '일정 미설정';
            const memberCount = item.member_count ?? 0;
            return (
              <TouchableOpacity
                style={[
                  styles.groupRow,
                  isFirst && styles.memberRowFirst,
                  isLast && styles.memberRowLast,
                  !isLast && styles.memberRowDivider,
                ]}
                onPress={() => router.push(`/groups/${item.id}` as any)}
                activeOpacity={0.7}
              >
                <View style={styles.groupIconBox}>
                  <Ionicons name="people" size={22} color="#C0755A" />
                </View>
                <View style={styles.groupInfo}>
                  <View style={styles.groupNameRow}>
                    <Text style={styles.groupName}>{item.name}</Text>
                    <View style={styles.groupCountBadge}>
                      <Text style={styles.groupCountText}>
                        {memberCount}명{item.max_members ? `/${item.max_members}명` : ''}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.groupSchedule}>{scheduleStr}</Text>
                </View>
                <Ionicons name="chevron-forward" size={16} color="#C4B49E" />
              </TouchableOpacity>
            );
          }}
        />
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F7F0E9' },

  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingTop: 16, paddingBottom: 14,
  },
  headerTitle: { fontSize: 28, fontWeight: '800', color: '#3E2B22' },
  headerSub: { fontSize: 14, color: '#8B7355', marginTop: 2 },
  registerBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: '#C0755A',
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20,
    shadowColor: '#C0755A', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.25, shadowRadius: 8, elevation: 3,
  },
  registerBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },

  segmentWrap: {
    flexDirection: 'row', marginHorizontal: 16, marginBottom: 12,
    backgroundColor: 'rgba(0,0,0,0.07)', borderRadius: 12, padding: 3,
  },
  segBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 5, paddingVertical: 8, borderRadius: 10,
  },
  segBtnActive: { backgroundColor: '#C0755A' },
  segBtnText: { fontSize: 14, fontWeight: '700', color: '#8B7355' },
  segBtnTextActive: { color: '#fff' },

  packageCard: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: '#FBF2EF',
    marginHorizontal: 16, marginBottom: 12,
    borderRadius: 18, paddingHorizontal: 16, paddingVertical: 12,
    borderWidth: 1, borderColor: '#EDE0D4',
  },
  packageLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  packageIconBox: {
    width: 36, height: 36, borderRadius: 10,
    backgroundColor: '#EDE0D4',
    justifyContent: 'center', alignItems: 'center',
  },
  packageTitle: { fontSize: 14, fontWeight: '700', color: '#3E2B22' },
  packageDesc: { fontSize: 11, color: '#8B7355', marginTop: 2, marginBottom: 1 },
  packageSub: { fontSize: 12, color: '#8B7355', marginTop: 1 },
  packageRight: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  packageAction: { fontSize: 13, fontWeight: '600', color: '#C0755A' },

  searchWrap: {
    flexDirection: 'row', alignItems: 'center',
    marginHorizontal: 16, marginBottom: 10,
    backgroundColor: '#fff', borderRadius: 12,
    paddingHorizontal: 14, paddingVertical: 10,
    borderWidth: 1, borderColor: '#EDE0D4',
  },
  searchInput: { flex: 1, fontSize: 14, color: '#3E2B22' },

  filterScrollWrap: { height: 48, marginBottom: 12 },
  filterChips: { paddingHorizontal: 16, paddingVertical: 4, gap: 8, flexDirection: 'row', alignItems: 'center' },
  chip: {
    paddingHorizontal: 15, paddingVertical: 0,
    minHeight: 40,
    borderRadius: 20, backgroundColor: '#fff',
    borderWidth: 1, borderColor: '#D5C9BC',
    justifyContent: 'center', alignItems: 'center',
  },
  chipActive: { backgroundColor: '#C0755A', borderColor: '#C0755A' },
  chipText: { fontSize: 14, fontWeight: '600', color: '#3E2B22', lineHeight: 20, includeFontPadding: false },
  chipTextActive: { color: '#fff' },

  listContent: { paddingHorizontal: 16, paddingBottom: 100 },

  memberRow: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#fff',
    paddingHorizontal: 16, paddingVertical: 14,
    minHeight: 76,
  },
  memberRowFirst: { borderTopLeftRadius: 20, borderTopRightRadius: 20 },
  memberRowLast: { borderBottomLeftRadius: 20, borderBottomRightRadius: 20 },
  memberRowDivider: { borderBottomWidth: 1, borderBottomColor: '#EDE0D4' },
  memberRowUnread: { borderLeftWidth: 3, borderLeftColor: '#C0755A' },
  memberAvatar: {
    width: 44, height: 44, borderRadius: 22,
    justifyContent: 'center', alignItems: 'center',
    marginRight: 12,
  },
  memberAvatarText: { fontSize: 17, fontWeight: '700' },
  memberInfo: { flex: 1 },
  memberNameRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 3 },
  memberName: { fontSize: 15, fontWeight: '700', color: '#3E2B22' },
  levelBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  levelText: { fontSize: 11, fontWeight: '600' },
  memberPhone: { fontSize: 13, color: '#8B7355' },
  newMsgBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    backgroundColor: '#C0755A', borderRadius: 8,
    paddingHorizontal: 6, paddingVertical: 2,
  },
  newMsgText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  newMsgCount: {
    backgroundColor: 'rgba(255,255,255,0.3)', borderRadius: 8,
    paddingHorizontal: 5, paddingVertical: 1, marginLeft: 2,
  },
  newMsgCountText: { color: '#fff', fontSize: 12, fontWeight: '800' },

  groupRow: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#fff', paddingHorizontal: 16, paddingVertical: 14, minHeight: 72,
  },
  groupIconBox: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: '#FBF2EF',
    justifyContent: 'center', alignItems: 'center', marginRight: 12,
  },
  groupInfo: { flex: 1 },
  groupNameRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  groupName: { fontSize: 15, fontWeight: '700', color: '#3E2B22' },
  groupCountBadge: { backgroundColor: '#FBF2EF', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  groupCountText: { fontSize: 12, fontWeight: '600', color: '#C0755A' },
  groupSchedule: { fontSize: 13, color: '#8B7355' },

  empty: { alignItems: 'center', padding: 60 },
  emptyText: { fontSize: 15, color: '#C4B49E', fontWeight: '500', marginTop: 12 },
});
