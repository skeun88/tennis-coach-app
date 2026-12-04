import { useEffect, useState, useCallback, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  View, Text, StyleSheet, ScrollView, FlatList, TouchableOpacity,
  Alert, ActivityIndicator, Modal, AppState, Animated,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { Colors, Radius, Shadow } from '../../lib/theme';
import TerracottaRefreshControl from '../../components/TerracottaRefreshControl';
import SkeletonBox from '../../components/SkeletonBox';
import { FLOATING_TAB_BAR_SPACE } from '../../components/GlassTabBar';
import { useSubscription } from '../../hooks/useSubscription';
import { notifyMemberAbsent, notifyReregister, notifyLessonCountUpdate } from '../../lib/notifications';
import PlanUpsellModal from "../../components/PlanUpsellModal";
import CoachQRModal from '../../components/CoachQRModal';
import CoachingStyleModal from '../../components/CoachingStyleModal';
import NextLessonBriefingCard from '../../components/NextLessonBriefingCard';
import OnboardingModal from '../../components/OnboardingModal';
import BottomSheetModal from '../../components/BottomSheetModal';
import {
  fetchHomeData,
  fetchTodayCards,
  fetchChurnRisk,
  fetchAutoGenSuggestion,
  getMemCache,
  isFresh,
  persistHomeData,
  patchTodayCardsCache,
  getKSTDateString,
  msUntilNextKSTMidnight,
  type HomeData,
  type HomeStats,
  type TodayCard,
  type ChurnRiskMember,
  type AutoGenSuggestion,
  type InterestMember,
  type TrialMember,
  type WebInquiryCounts,
} from '../../lib/homeDataLoader';

const ABSENCE_REASONS = ['개인사정', '부상', '일정충돌', '무단결석', '기타'] as const;
const DEDUCTION_TYPES = ['정상차감', '미차감', '보강예정'] as const;

// TodayMemberCard alias — same shape as shared TodayCard
type TodayMemberCard = TodayCard;

export default function HomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [stats, setStats] = useState<HomeStats>({
    totalMembers: 0, todayLessons: 0, unpaidMembers: 0, expiringMembers: 0,
  });
  const [todayCards, setTodayCards] = useState<TodayMemberCard[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingAttendance, setLoadingAttendance] = useState<string | null>(null);
  // realtime이 출석 처리 중 stale 캐시로 상태를 덮어쓰는 것을 방지
  const attendanceOpInProgress = useRef(false);
  // 출석/결석 버튼 아이콘 스프링 애니메이션 (cardKey → Animated.Value)
  const attendScaleMap = useRef<Map<string, Animated.Value>>(new Map());
  const absentScaleMap = useRef<Map<string, Animated.Value>>(new Map());
  // 카드 전체 opacity 페이드 (처리 중 dim → 완료 후 복귀)
  const cardOpacityMap = useRef<Map<string, Animated.Value>>(new Map());
  function getAttendAnim(key: string) {
    if (!attendScaleMap.current.has(key)) attendScaleMap.current.set(key, new Animated.Value(1));
    return attendScaleMap.current.get(key)!;
  }
  function getAbsentAnim(key: string) {
    if (!absentScaleMap.current.has(key)) absentScaleMap.current.set(key, new Animated.Value(1));
    return absentScaleMap.current.get(key)!;
  }
  function getCardOpacityAnim(key: string) {
    if (!cardOpacityMap.current.has(key)) cardOpacityMap.current.set(key, new Animated.Value(1));
    return cardOpacityMap.current.get(key)!;
  }
  function springBounce(anim: Animated.Value) {
    anim.setValue(0.75);
    Animated.spring(anim, { toValue: 1, friction: 4, tension: 180, useNativeDriver: true }).start();
  }
  function cardDimThenRestore(key: string) {
    const anim = getCardOpacityAnim(key);
    Animated.sequence([
      Animated.timing(anim, { toValue: 0.55, duration: 80, useNativeDriver: true }),
      Animated.timing(anim, { toValue: 1, duration: 250, useNativeDriver: true }),
    ]).start();
  }
  const [coachEmail, setCoachEmail] = useState('');
  const [userId, setUserId] = useState<string | null>(null);
  const [publicSlug, setPublicSlug] = useState<string | null>(null);
  const [profileIsPublic, setProfileIsPublic] = useState<boolean>(false);
  const [autoGenSuggestion, setAutoGenSuggestion] = useState<{memberId: string; name: string; time: string}[]>([]);

  // 결석 모달
  const [absenceModal, setAbsenceModal] = useState(false);
  const [absenceCard, setAbsenceCard] = useState<TodayMemberCard | null>(null);
  const [selectedReason, setSelectedReason] = useState('');
  const [selectedDeduction, setSelectedDeduction] = useState('');
  const [savingAbsence, setSavingAbsence] = useState(false);
  const [knowledgeCount, setKnowledgeCount] = useState(0);
  const [knowledgeModal, setKnowledgeModal] = useState(false);
  const [homeUpsellVisible, setHomeUpsellVisible] = useState(false);
  const [showChatHint, setShowChatHint] = useState(false);
  const { canUse, subscription } = useSubscription();

  // today를 state로 관리: 한국 시간(KST) 기준, 자정이 지나면 자동 갱신
  const [today, setToday] = useState(() => getKSTDateString());
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);

  // 미납/만료 모달 상태
  const [unpaidModal, setUnpaidModal] = useState(false);
  const [expiringModal, setExpiringModal] = useState(false);
  const [unpaidMemberList, setUnpaidMemberList] = useState<{id:string;name:string;level:string;remaining_credits:number}[]>([]);
  const [expiringMemberList, setExpiringMemberList] = useState<{id:string;name:string;level:string;remaining_credits:number}[]>([]);

  // QR 모달
  const [qrModalVisible, setQrModalVisible] = useState(false);

  // 레슨권 등록 유도 모달
  const [noPackageModal, setNoPackageModal] = useState(false);

  // 레슨가능시간 힌트 모달
  const [availabilityHintModal, setAvailabilityHintModal] = useState(false);

  // ④ 이탈 위험
  const [churnRiskList, setChurnRiskList] = useState<ChurnRiskMember[]>([]);
  const [churnModal, setChurnModal] = useState(false);

  // ⑤ 재등록
  const [sendingNotif, setSendingNotif] = useState<string | null>(null);

  // ① 체험 회원
  const [trialCount, setTrialCount] = useState(0);
  const [trialModal, setTrialModal] = useState(false);
  const [trialMembers, setTrialMembers] = useState<TrialMember[]>([]);
  const [trialCardShown, setTrialCardShown] = useState(false);
  const trialCardOpacity = useRef(new Animated.Value(1)).current;
  const prevTrialCountRef = useRef(0);

  // ⑥ 웹 상담 문의
  const [webInquiryCounts, setWebInquiryCounts] = useState<WebInquiryCounts>({
    newInquiry: 0, consulting: 0, trialScheduled: 0, hasUnread: false,
  });

  // ⑦ 코치 알림함 unread count
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);
  const contentOpacity = useRef(new Animated.Value(0)).current;

  // ③ 관심 회원 (member_interest)
  const [interestList, setInterestList] = useState<InterestMember[]>([]);

  function hydrateFromData(data: HomeData) {
    setCoachEmail(data.coachEmail);
    setUserId(data.userId);
    setStats(data.stats);
    setTodayCards(data.todayCards);
    setChurnRiskList(data.churnRiskList);
    setTrialCount(data.trialCount);
    setTrialMembers(data.trialMembers);
    setInterestList(data.interestList);
    setKnowledgeCount(data.knowledgeCount);
    setAutoGenSuggestion(data.autoGenSuggestion);
    if (data.webInquiryCounts) setWebInquiryCounts(data.webInquiryCounts);
  }

  async function loadAll(targetDate?: string, force = false) {
    const date = targetDate ?? today;
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const currentUserId = user.id;

    // 캐시가 fresh하고 날짜가 같으면 바로 반환 (중복 조회 방지).
    // 단, 당겨서 새로고침(force)이면 캐시를 건너뛰고 서버에서 다시 조회한다.
    const cached = getMemCache(user.id);
    if (!force && cached && isFresh(cached) && cached.today === date) {
      hydrateFromData(cached);
      setInitialLoaded(true);
      setLoadError(false);
      return;
    }

    setCoachEmail(user.email ?? '');
    setUserId(user.id);

    // 레슨가능시간 힌트 모달 (최초 3회 + 주 1회)
    checkAvailabilityHint(user.id);

    // 레슨권 없으면 모달 (최초 1회)
    const dismissed = await AsyncStorage.getItem(`no_package_modal_dismissed_${user.id}`);
    if (!dismissed) {
      const { count: pkgCount } = await supabase
        .from('lesson_packages')
        .select('id', { count: 'exact', head: true })
        .eq('coach_id', user.id);
      if ((pkgCount ?? 0) === 0) setNoPackageModal(true);
    }

    try {
      const data = await fetchHomeData(user.id, user.email ?? '', date);
      // fetch 완료 후 로그아웃 등으로 user가 바뀌었으면 버림
      const { data: { user: nowUser } } = await supabase.auth.getUser();
      if (nowUser?.id !== currentUserId) return;
      await persistHomeData(user.id, data);
      hydrateFromData(data);
      setInitialLoaded(true);
      setLoadError(false);
    } catch (e) {
      console.error('[홈] 데이터 로드 실패:', e);
      if (!initialLoaded) setLoadError(true);
    }
  }

  async function loadTodayCards(uid: string, targetDate?: string) {
    const date = targetDate ?? today;
    const cards = await fetchTodayCards(uid, date);
    setTodayCards(cards);
    // 캐시도 최신 출석 상태로 패치 → 화면 재진입 시 stale 캐시가 덮어쓰는 현상 방지
    patchTodayCardsCache(uid, cards);
  }

  async function handleAutoGenLessons() {
    if (!userId || autoGenSuggestion.length === 0) return;
    for (const s of autoGenSuggestion) {
      const startTime = s.time;
      if (!startTime) continue;
      const { data: member } = await supabase
        .from('members')
        .select('fixed_lesson_duration')
        .eq('id', s.memberId)
        .single();
      const durationMins = (member?.fixed_lesson_duration as number) ?? 60;
      const [h, m] = startTime.split(':').map(Number);
      const endDate = new Date(2000, 0, 1, h, m + durationMins);
      const endTime = `${String(endDate.getHours()).padStart(2, '0')}:${String(endDate.getMinutes()).padStart(2, '0')}:00`;

      const { data: existingLesson } = await supabase
        .from('lessons')
        .select('id')
        .eq('coach_id', userId)
        .eq('date', today)
        .eq('start_time', startTime + ':00')
        .maybeSingle();

      let lessonId: string;
      if (existingLesson) {
        lessonId = existingLesson.id;
      } else {
        const { data: lesson } = await supabase.from('lessons').insert({
          coach_id: userId,
          title: `${today} 레슨`,
          date: today,
          start_time: startTime,
          end_time: endTime,
        }).select().single();
        if (!lesson) continue;
        lessonId = lesson.id;
      }

      const { data: already } = await supabase
        .from('lesson_members')
        .select('id')
        .eq('lesson_id', lessonId)
        .eq('member_id', s.memberId)
        .maybeSingle();
      if (!already) {
        await supabase.from('lesson_members').insert({ lesson_id: lessonId, member_id: s.memberId });
      }
    }
    await loadAll();
  }

  async function loadUnpaidMembers() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data } = await supabase.from('members')
      .select('id, name, level, remaining_credits')
      .eq('coach_id', user.id)
      .eq('is_active', true)
      .eq('remaining_credits', 0)
      .order('name');
    setUnpaidMemberList(data ?? []);
  }

  async function loadExpiringMembers() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data } = await supabase.from('members')
      .select('id, name, level, remaining_credits')
      .eq('coach_id', user.id)
      .eq('is_active', true)
      .gt('remaining_credits', 0)
      .lte('remaining_credits', 2)
      .order('remaining_credits');
    setExpiringMemberList(data ?? []);
  }

  async function loadUnreadNotifCount() {
    const { count } = await supabase
      .from('coach_notifications')
      .select('id', { count: 'exact', head: true })
      .eq('is_read', false);
    setUnreadNotifCount(count ?? 0);
  }

  useFocusEffect(useCallback(() => {
    loadAll();
    loadUnreadNotifCount();
  }, []));

  useEffect(() => {
    if (!userId) return;
    supabase.from('coach_profiles').select('public_slug, is_public').eq('coach_id', userId).maybeSingle()
      .then(({ data }) => {
        setPublicSlug(data?.public_slug ?? null);
        setProfileIsPublic(data?.is_public ?? false);
      });
  }, [userId]);

  // 스켈레톤 → 실제 콘텐츠 fade-in
  useEffect(() => {
    if (initialLoaded) {
      Animated.timing(contentOpacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
    }
  }, [initialLoaded]);

  // 체험 회원 카드 페이드 인/아웃
  useEffect(() => {
    const prev = prevTrialCountRef.current;
    prevTrialCountRef.current = trialCount;
    if (trialCount > 0 && prev === 0) {
      setTrialCardShown(true);
      trialCardOpacity.setValue(0);
      Animated.timing(trialCardOpacity, { toValue: 1, duration: 280, useNativeDriver: true }).start();
    } else if (trialCount === 0 && prev > 0) {
      Animated.timing(trialCardOpacity, { toValue: 0, duration: 280, useNativeDriver: true }).start(() => {
        setTrialCardShown(false);
      });
    }
  }, [trialCount]);

  // 한국 자정(KST 00:00) 기준 자동 갱신 타이머
  useEffect(() => {
    const timer = setTimeout(() => {
      const newDate = getKSTDateString();
      setToday(newDate);
      loadAll(newDate);
    }, msUntilNextKSTMidnight());

    return () => clearTimeout(timer);
  }, [today]);

  // 앱 포그라운드 복귀 시 날짜 확인 및 재조회
  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        const currentDate = getKSTDateString();
        setToday(prev => {
          if (currentDate !== prev) loadAll(currentDate);
          else loadAll();
          return currentDate;
        });
      }
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    AsyncStorage.getItem('chat_hint_dismissed').then(val => {
      if (!val) setShowChatHint(true);
    });
  }, []);

  async function checkAvailabilityHint(uid: string) {
    const countKey = `availability_hint_count_${uid}`;
    const lastKey = `availability_hint_last_shown_${uid}`;
    const [countRaw, lastRaw] = await Promise.all([
      AsyncStorage.getItem(countKey),
      AsyncStorage.getItem(lastKey),
    ]);
    const count = parseInt(countRaw ?? '0', 10);
    const last = parseInt(lastRaw ?? '0', 10);
    const now = Date.now();
    const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
    const shouldShow = count < 3 || (now - last) > WEEK_MS;
    if (shouldShow) {
      setAvailabilityHintModal(true);
      await Promise.all([
        AsyncStorage.setItem(countKey, String(count + 1)),
        AsyncStorage.setItem(lastKey, String(now)),
      ]);
    }
  }

  function dismissChatHint() {
    setShowChatHint(false);
    AsyncStorage.setItem('chat_hint_dismissed', '1');
  }

  // 로그아웃/계정 변경 시 상태 초기화
  useEffect(() => {
    const { data: { subscription: authSub } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setInitialLoaded(false);
        setLoadError(false);
        setStats({ totalMembers: 0, todayLessons: 0, unpaidMembers: 0, expiringMembers: 0 });
        setTodayCards([]);
        setChurnRiskList([]);
        setTrialMembers([]);
        setInterestList([]);
      }
    });
    return () => authSub.unsubscribe();
  }, []);

  // Realtime: lessons/members 변경 시 홈 즉시 갱신 (새 회원 등록 등)
  useEffect(() => {
    let channel: any = null;
    let coachId: string | null = null;

    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user) return;
      coachId = user.id;

      channel = supabase
        .channel('home_realtime_' + user.id)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'lessons' }, (payload) => {
          const row = payload.new as any;
          if (row.coach_id !== coachId) return;
          loadAll();
        })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'members' }, (payload) => {
          const row = payload.new as any;
          if (row.coach_id !== coachId) return;
          loadAll();
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'members' }, (payload) => {
          const row = payload.new as any;
          if (row.coach_id !== coachId) return;
          // 출석 처리 중에는 realtime이 stale 캐시로 덮어쓰지 않도록 스킵
          if (attendanceOpInProgress.current) return;
          loadAll();
        })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'payments' }, (payload) => {
          const row = payload.new as any;
          if (row.coach_id !== coachId) return;
          loadAll();
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'payments' }, (payload) => {
          const row = payload.new as any;
          if (row.coach_id !== coachId) return;
          loadAll();
        })
        .subscribe();
    });

    return () => {
      if (channel) supabase.removeChannel(channel);
    };
  }, []);


  async function handleSignOut() {
    Alert.alert('로그아웃', '로그아웃 하시겠습니까?', [
      { text: '취소', style: 'cancel' },
      { text: '로그아웃', style: 'destructive', onPress: () => supabase.auth.signOut() },
    ]);
  }

  // 출석 처리 (출석 버튼)
  async function handleAttend(card: TodayMemberCard) {
    if (!userId) return;
    const key = `${card.lessonId}:${card.memberId}`;
    attendanceOpInProgress.current = true;
    setLoadingAttendance(key);
    // 낙관적 업데이트: DB 완료 전에 즉시 UI 반영
    const newAttended = !card.attended;
    setTodayCards(prev => prev.map(c =>
      c.lessonId === card.lessonId && c.memberId === card.memberId
        ? { ...c, attended: newAttended, isAbsent: newAttended ? false : c.isAbsent }
        : c
    ));
    try {
      if (card.attended) {
        // 출석 되돌리기
        if (card.attendanceId) {
          await supabase.from('attendance').delete().eq('id', card.attendanceId);
          // deduct_credit이 true였을 때만 +1 복구 (atomic RPC 사용 — stale read 방지)
          if (card.deductCredit) {
            await supabase.rpc('adjust_remaining_credits', { p_member_id: card.memberId, p_delta: 1 });
          }
          const { data: currMem } = await supabase.from('members').select('lesson_count').eq('id', card.memberId).maybeSingle();
          await supabase.from('members')
            .update({ lesson_count: Math.max(0, (currMem?.lesson_count ?? 0) - 1) })
            .eq('id', card.memberId);
        }
      } else {
        // 출석 처리 (결석→출석 or 미처리→출석)
        const wasDeducted = card.deductCredit;
        await supabase.from('attendance').upsert({
          lesson_id: card.lessonId,
          member_id: card.memberId,
          status: '출석',
          deduct_credit: true,
          absence_reason: null,
          deduction_type: null,
        }, { onConflict: 'lesson_id,member_id' });
        // 이전에 차감 안 됐을 때만 차감 (atomic RPC 사용 — stale read 방지)
        if (!wasDeducted) {
          // remainingCredits > 0 일 때만 차감 (0이면 체험 완료 케이스 — DB constraint 방어)
          if (card.remainingCredits > 0) {
            await supabase.rpc('adjust_remaining_credits', { p_member_id: card.memberId, p_delta: -1 });
          }
          // 체험 회원은 잔여 없음 알림 억제 (1회 체험 완료가 정상 케이스)
          if (card.remainingCredits === 0 && !card.isTrial) {
            Alert.alert('잔여 레슨 횟수가 없습니다.', '이 회원의 레슨 횟수가 없습니다.\n충전이 필요합니다.');
          }

          // PN-11: 회원에게 레슨 횟수 안내
          const newRemaining = Math.max(0, card.remainingCredits - 1);
          notifyLessonCountUpdate(card.memberId, newRemaining).catch(() => {});

          // PN-04: 잔여 1회 시 코치에게 재등록 알림 (체험 회원 제외)
          if (newRemaining === 1 && userId && !card.isTrial) {
            notifyReregister(userId, card.memberName, card.memberId).catch(() => {});
          }
        }
        // 멤버앱 출석 횟수 동기화 (lesson_count +1)
        const { data: mem } = await supabase.from('members').select('lesson_count').eq('id', card.memberId).maybeSingle();
        await supabase.from('members')
          .update({ lesson_count: (mem?.lesson_count ?? 0) + 1 })
          .eq('id', card.memberId);
      }
      await loadTodayCards(userId);
    } catch {
      // 실패 시 낙관적 업데이트 롤백
      await loadTodayCards(userId);
      Alert.alert('오류', '출석 처리 중 오류가 발생했습니다.');
    } finally {
      attendanceOpInProgress.current = false;
      setLoadingAttendance(null);
    }
  }

  // 결석 버튼 클릭
  async function handleAbsenceBtn(card: TodayMemberCard) {
    if (card.isAbsent) {
      // 결석 되돌리기
      if (!userId || !card.attendanceId) return;
      const key = `${card.lessonId}:${card.memberId}`;
      attendanceOpInProgress.current = true;
      setLoadingAttendance(key);
      try {
        await supabase.from('attendance').delete().eq('id', card.attendanceId);
        if (card.deductCredit) {
          await supabase.rpc('adjust_remaining_credits', { p_member_id: card.memberId, p_delta: 1 });
        }
        await loadTodayCards(userId);
      } finally {
        attendanceOpInProgress.current = false;
        setLoadingAttendance(null);
      }
    } else {
      // 결석 모달 오픈
      setAbsenceCard(card);
      setSelectedReason('');
      setSelectedDeduction('');
      setAbsenceModal(true);
    }
  }

  async function handleAbsenceSave() {
    if (!userId || !absenceCard || !selectedReason || !selectedDeduction) return;
    const card = absenceCard;
    setSavingAbsence(true);
    attendanceOpInProgress.current = true;
    const key = `${card.lessonId}:${card.memberId}`;
    setLoadingAttendance(key);
    try {
      const willDeduct = selectedDeduction === '정상차감';
      const wasDeducted = card.deductCredit;

      await supabase.from('attendance').upsert({
        lesson_id: card.lessonId,
        member_id: card.memberId,
        status: '결석',
        deduct_credit: willDeduct,
        absence_reason: selectedReason,
        deduction_type: selectedDeduction,
      }, { onConflict: 'lesson_id,member_id' });

      // 크레딧 조정 (atomic RPC — stale read 방지)
      if (willDeduct && !wasDeducted) {
        await supabase.rpc('adjust_remaining_credits', { p_member_id: card.memberId, p_delta: -1 });
      } else if (!willDeduct && wasDeducted) {
        await supabase.rpc('adjust_remaining_credits', { p_member_id: card.memberId, p_delta: 1 });
      }

      // PN-13: 결석 알림
      try { await notifyMemberAbsent(card.memberId); } catch (e) { console.error('[PUSH] 결석 알림 실패:', e); }
      setAbsenceModal(false);
      setAbsenceCard(null);
      setSelectedReason('');
      setSelectedDeduction('');
      await loadTodayCards(userId);
    } catch {
      Alert.alert('오류', '처리 중 오류가 발생했습니다.');
    } finally {
      attendanceOpInProgress.current = false;
      setSavingAbsence(false);
      setLoadingAttendance(null);
    }
  }

  const LEVEL_COLOR: Record<string, string> = Colors.level;

  const processedToday = todayCards.filter(c => c.attended || c.isAbsent);
  const unprocessedToday = todayCards.filter(c => !c.attended && !c.isAbsent);

  function getBannerSubText() {
    if (todayCards.length === 0) return '오늘 예정된 레슨이 없어요';
    if (unprocessedToday.length === 0) return '오늘 레슨을 모두 완료했어요';
    if (unprocessedToday.length === 1) {
      const last = unprocessedToday[0];
      return `마지막 레슨 ${last.startTime.slice(0, 5)} · ${last.memberName}`;
    }
    if (processedToday.length === 0) {
      const firstTime = todayCards[0].startTime;
      const cnt = todayCards.filter(c => c.startTime === firstTime).length;
      return cnt > 1
        ? `첫 레슨 ${firstTime.slice(0, 5)} · 회원 ${cnt}`
        : `첫 레슨 ${firstTime.slice(0, 5)} · ${todayCards[0].memberName}`;
    }
    const next = unprocessedToday[0];
    return `다음 레슨 ${next.startTime.slice(0, 5)} · ${next.memberName}`;
  }

  if (!initialLoaded) {
    return (
      <View style={[styles.screenWrapper, { paddingTop: insets.top }]}>
        <View style={[styles.header, { paddingTop: 16 }]}>
          <View>
            <SkeletonBox width={120} height={16} borderRadius={8} style={{ marginBottom: 8 }} />
            <SkeletonBox width={160} height={26} borderRadius={8} />
          </View>
        </View>
        {loadError ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
            <Text style={{ fontSize: 15, color: '#8B7355', fontWeight: '500' }}>정보를 불러오지 못했어요</Text>
            <TouchableOpacity
              style={{ backgroundColor: '#C0755A', paddingHorizontal: 20, paddingVertical: 10, borderRadius: 10 }}
              onPress={() => { setLoadError(false); loadAll(); }}
            >
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 14 }}>다시 시도</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={{ paddingHorizontal: 16, gap: 14 }}>
            {/* 오늘 레슨 배너 스켈레톤 */}
            <SkeletonBox width="100%" height={100} borderRadius={20} />
            {/* 스탯 카드 3개 스켈레톤 */}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <SkeletonBox width="31%" height={72} borderRadius={16} />
              <SkeletonBox width="31%" height={72} borderRadius={16} />
              <SkeletonBox width="31%" height={72} borderRadius={16} />
            </View>
            {/* 섹션 타이틀 */}
            <SkeletonBox width={80} height={18} borderRadius={6} style={{ marginTop: 8 }} />
            {/* 레슨 카드 스켈레톤 3개 */}
            {[0, 1, 2].map(i => (
              <View key={i} style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderRadius: 16, padding: 14, gap: 12, borderWidth: 1, borderColor: '#EDE0D4' }}>
                <SkeletonBox width={48} height={18} borderRadius={6} />
                <View style={{ width: 1, alignSelf: 'stretch', backgroundColor: '#D9CFC7', marginHorizontal: 4 }} />
                <View style={{ flex: 1, gap: 8 }}>
                  <SkeletonBox width="60%" height={16} borderRadius={6} />
                  <SkeletonBox width="80%" height={13} borderRadius={6} />
                </View>
                <View style={{ gap: 6 }}>
                  <SkeletonBox width={52} height={48} borderRadius={12} />
                </View>
              </View>
            ))}
          </View>
        )}
      </View>
    );
  }

  return (
    <Animated.View style={[styles.screenWrapper, { paddingTop: insets.top, opacity: contentOpacity }]}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={{ paddingBottom: insets.bottom + FLOATING_TAB_BAR_SPACE + 24 }}
        refreshControl={
          <TerracottaRefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              try { await loadAll(undefined, true); }
              catch (e) { console.error('[홈] 새로고침 실패:', e); Alert.alert('새로고침 실패', '네트워크 상태를 확인하고 다시 시도해 주세요.'); }
              finally { setRefreshing(false); }
            }}
          />
        }
      >
        {/* ── 헤더 ── */}
        <View style={[styles.header, { paddingTop: 16 }]}>
          <View>
            <Text style={styles.headerGreeting}>
              <Text style={styles.headerGreetingBold}>KERRI</Text>
              <Text style={styles.headerGreetingLight}> Studio</Text>
            </Text>
            <Text style={styles.headerSubtitle}>나의 코칭 공간</Text>
          </View>
          <View style={styles.headerIcons}>
            {userId ? (
              <TouchableOpacity onPress={() => setQrModalVisible(true)} style={styles.iconBtn}>
                <Ionicons name="qr-code-outline" size={22} color="#3E2B22" />
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity onPress={() => router.push('/settings/availability')} style={styles.iconBtn}>
              <Ionicons name="time-outline" size={22} color="#3E2B22" />
            </TouchableOpacity>
            <TouchableOpacity onPress={() => router.push('/notifications/inbox')} style={styles.iconBtn}>
              <Ionicons name="notifications-outline" size={22} color="#3E2B22" />
              {unreadNotifCount > 0 && (
                <View style={styles.notifBadge}>
                  <Text style={styles.notifBadgeText}>
                    {unreadNotifCount > 99 ? '99+' : String(unreadNotifCount)}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
          </View>
        </View>

        {/* ── 섹션1: 오늘 레슨 배너 ── */}
        <TouchableOpacity
          style={styles.todayBannerCard}
          onPress={() => router.navigate('/(tabs)/schedule' as any)}
          activeOpacity={0.85}
        >
          <View style={styles.todayBannerLeft}>
            <Text style={styles.todayBannerLabel}>오늘 레슨</Text>
            <Text style={styles.todayBannerCount}>{processedToday.length}/{todayCards.length}</Text>
            <Text style={styles.todayBannerFirst}>{getBannerSubText()}</Text>
          </View>
          <View style={styles.todayBannerRight}>
            <Text style={styles.todayBannerDate}>
              {new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' })}
            </Text>
            <Ionicons name="calendar-outline" size={52} color="rgba(255,255,255,0.25)" />
          </View>
        </TouchableOpacity>

        {/* ── 섹션2: 3개 스탯 카드 ── */}
        <View style={styles.statsRow3}>
          <TouchableOpacity style={styles.stat3Card} onPress={() => router.push('/(tabs)/members')} activeOpacity={0.85}>
            <Text style={styles.stat3Value}>{stats.totalMembers}</Text>
            <Text style={styles.stat3Label}>전체 회원</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.stat3Card, stats.unpaidMembers > 0 && styles.stat3CardAlert]}
            activeOpacity={0.85}
            onPress={() => { loadUnpaidMembers(); setUnpaidModal(true); }}
          >
            <Text style={[styles.stat3Value, stats.unpaidMembers > 0 && { color: '#D9534F' }]}>
              {stats.unpaidMembers}
            </Text>
            <Text style={[styles.stat3Label, stats.unpaidMembers > 0 && { color: '#D9534F' }]}>미납</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.stat3Card, stats.expiringMembers > 0 && styles.stat3CardWarn]}
            activeOpacity={0.85}
            onPress={() => { loadExpiringMembers(); setExpiringModal(true); }}
          >
            <Text style={[styles.stat3Value, stats.expiringMembers > 0 && { color: '#D97706' }]}>
              {stats.expiringMembers}
            </Text>
            <Text style={[styles.stat3Label, stats.expiringMembers > 0 && { color: '#D97706' }]}>만료예정</Text>
          </TouchableOpacity>
        </View>

        {/* ── 섹션3: 알림 카드들 ── */}
        {(webInquiryCounts.newInquiry > 0 || webInquiryCounts.consulting > 0 || webInquiryCounts.trialScheduled > 0) && (
          <TouchableOpacity
            style={[styles.alertCard, webInquiryCounts.hasUnread && styles.alertCardHighlight]}
            onPress={() => router.push('/consultations/' as any)}
            activeOpacity={0.85}
          >
            <View style={[styles.alertIconWrap, { backgroundColor: '#FCE8E0' }]}>
              <Ionicons name="chatbubble-ellipses-outline" size={18} color="#C0755A" />
              {webInquiryCounts.hasUnread && <View style={styles.unreadDot} />}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.alertTitle}>신규 상담 및 체험</Text>
              <View style={styles.inquiryRow}>
                {webInquiryCounts.newInquiry > 0 && (
                  <Text style={[styles.inquiryChip, styles.inquiryChipNew]}>신규 {webInquiryCounts.newInquiry}건</Text>
                )}
                {webInquiryCounts.consulting > 0 && (
                  <Text style={[styles.inquiryChip, styles.inquiryChipConsulting]}>상담 중 {webInquiryCounts.consulting}건</Text>
                )}
                {webInquiryCounts.trialScheduled > 0 && (
                  <Text style={[styles.inquiryChip, styles.inquiryChipTrial]}>체험 예정 {webInquiryCounts.trialScheduled}건</Text>
                )}
              </View>
            </View>
            <Ionicons name="chevron-forward" size={16} color="#8B7355" />
          </TouchableOpacity>
        )}

        {trialCardShown && (
          <Animated.View style={{ opacity: trialCardOpacity }}>
            <TouchableOpacity style={styles.alertCard} onPress={() => setTrialModal(true)} activeOpacity={0.85}>
              <View style={[styles.alertIconWrap, { backgroundColor: '#FEF3C7' }]}>
                <Ionicons name="star-half" size={18} color="#D97706" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.alertTitle}>체험 중 {trialCount}명</Text>
                <Text style={styles.alertSub}>정규 전환 안내 확인</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color="#8B7355" />
            </TouchableOpacity>
          </Animated.View>
        )}

        {/* ── 섹션4: 다음 레슨 브리핑 ── */}
        <NextLessonBriefingCard
          nextCard={unprocessedToday[0] ?? null}
          hasToday={todayCards.length > 0}
          allDone={todayCards.length > 0 && unprocessedToday.length === 0}
          upcomingMemberIds={unprocessedToday.map(c => c.memberId)}
          onPressCard={(memberId, memberName, memberLevel) =>
            router.push({ pathname: '/members/ai-analysis', params: { memberId, memberName, memberLevel } } as any)
          }
          onPressViewRecord={(planId, reportId, memberId, memberName, memberLevel) =>
            router.push({ pathname: '/members/plan-detail', params: { planId, reportId, memberId, memberName, memberLevel } } as any)
          }
        />

        {/* ── 섹션5: 오늘 레슨 상세 ── */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>오늘 레슨</Text>
          <TouchableOpacity onPress={() => router.push('/lessons/new')}>
            <Ionicons name="add-circle-outline" size={22} color="#C0755A" />
          </TouchableOpacity>
        </View>

        {todayCards.length === 0 && autoGenSuggestion.length > 0 && (
          <View style={styles.autoGenBanner}>
            <View style={styles.autoGenHeader}>
              <Ionicons name="flash" size={18} color="#C0755A" />
              <Text style={styles.autoGenTitle}>오늘 고정 스케줄 회원이 있어요</Text>
            </View>
            {autoGenSuggestion.map(s => (
              <View key={s.memberId} style={styles.autoGenItem}>
                <Text style={styles.autoGenTime}>{s.time}</Text>
                <Text style={styles.autoGenName}>{s.name}</Text>
              </View>
            ))}
            <TouchableOpacity style={styles.autoGenBtn} onPress={handleAutoGenLessons}>
              <Text style={styles.autoGenBtnText}>레슨 자동 생성</Text>
            </TouchableOpacity>
          </View>
        )}

        {todayCards.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name="calendar-outline" size={40} color="#C4B49E" />
            <Text style={styles.emptyText}>오늘 예정된 레슨이 없습니다</Text>
            <TouchableOpacity style={styles.addLessonBtn} onPress={() => router.push('/lessons/new')}>
              <Text style={styles.addLessonBtnText}>레슨 추가하기</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.lessonCardsList}>
            {todayCards.map(card => {
              const cardKey = `${card.lessonId}:${card.memberId}`;
              const isLoading = loadingAttendance === cardKey;

              return (
                <Animated.View key={cardKey} style={{ opacity: getCardOpacityAnim(cardKey) }}>
                <TouchableOpacity
                  style={[
                    styles.lessonCard,
                    card.attended && styles.lessonCardAttended,
                    card.isAbsent && styles.lessonCardAbsent,
                  ]}
                  onPress={() => router.push(`/members/${card.memberId}`)}
                  activeOpacity={0.85}
                >
                  <View style={styles.lessonTimeBadge}>
                    <Text style={styles.lessonTimeText}>{card.startTime.slice(0, 5)}</Text>
                  </View>
                  <View style={styles.lessonTimeDivider} />

                  <View style={styles.lessonInfo}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                      <Text style={styles.lessonMemberName}>{card.memberName}</Text>
                      <View style={[styles.levelBadge, { backgroundColor: `${LEVEL_COLOR[card.memberLevel] ?? '#8B7355'}22` }]}>
                        <Text style={[styles.levelText, { color: LEVEL_COLOR[card.memberLevel] ?? '#8B7355' }]}>
                          {card.memberLevel}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.lessonPackageName} numberOfLines={1}>{card.lessonPackageName}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Ionicons name="layers-outline" size={12} color={card.isTrial ? '#D97706' : (card.remainingCredits <= 1 ? '#D9534F' : '#8B7355')} />
                      <Text style={[styles.creditsText, { color: card.isTrial ? '#D97706' : (card.remainingCredits <= 1 ? '#D9534F' : '#8B7355') }]}>
                        {card.isTrial
                          ? (card.remainingCredits > 0 ? `체험 ${card.remainingCredits}회` : '체험 완료')
                          : `잔여 ${card.remainingCredits}회`}
                      </Text>
                      {card.isAbsent && card.deductionType && (
                        <View style={styles.deductionBadge}>
                          <Text style={styles.deductionBadgeText}>{card.deductionType}</Text>
                        </View>
                      )}
                    </View>
                  </View>

                  {isLoading ? (
                    <ActivityIndicator size="small" color="#C0755A" style={{ marginLeft: 8 }} />
                  ) : (
                    <View style={styles.attendBtns}>
                      <TouchableOpacity
                        style={[styles.attendBtn, card.attended && styles.attendBtnActive]}
                        onPress={(e) => { e.stopPropagation?.(); springBounce(getAttendAnim(cardKey)); cardDimThenRestore(cardKey); handleAttend(card); }}
                        activeOpacity={0.9}
                      >
                        <Animated.View style={{ transform: [{ scale: getAttendAnim(cardKey) }] }}>
                          <Ionicons
                            name={card.attended ? 'checkmark-circle' : 'checkmark-circle-outline'}
                            size={28}
                            color={card.attended ? '#fff' : '#C0755A'}
                          />
                        </Animated.View>
                        <Text style={[styles.attendBtnLabel, card.attended && { color: '#fff' }]}>출석</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.absentBtn, card.isAbsent && styles.absentBtnActive]}
                        onPress={(e) => { e.stopPropagation?.(); springBounce(getAbsentAnim(cardKey)); cardDimThenRestore(cardKey); handleAbsenceBtn(card); }}
                        activeOpacity={0.9}
                      >
                        <Animated.View style={{ transform: [{ scale: getAbsentAnim(cardKey) }] }}>
                          <Ionicons
                            name={card.isAbsent ? 'close-circle' : 'close-circle-outline'}
                            size={28}
                            color={card.isAbsent ? '#fff' : '#D9534F'}
                          />
                        </Animated.View>
                        <Text style={[styles.absentBtnLabel, card.isAbsent && { color: '#fff' }]}>결석</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </TouchableOpacity>
                </Animated.View>
              );
            })}
          </View>
        )}

        <PlanUpsellModal
          visible={homeUpsellVisible}
          onClose={() => setHomeUpsellVisible(false)}
          context="ai_coaching_model"
          currentPlanId={subscription?.plan_id ?? 'free'}
        />
        <CoachingStyleModal
          visible={knowledgeModal}
          onClose={() => setKnowledgeModal(false)}
          onSaved={(count) => setKnowledgeCount(prev => prev + count)}
          onDeleted={() => setKnowledgeCount(prev => prev - 1)}
        />
        <OnboardingModal
          visible={noPackageModal}
          onRegister={() => { setNoPackageModal(false); router.push('/lesson-packages/new'); }}
          onDismiss={async () => {
            setNoPackageModal(false);
            if (userId) await AsyncStorage.setItem(`no_package_modal_dismissed_${userId}`, '1');
          }}
        />
        {userId ? (
          <CoachQRModal
            visible={qrModalVisible}
            onClose={() => setQrModalVisible(false)}
            coachId={userId}
            coachName={coachEmail.split('@')[0]}
            publicSlug={publicSlug}
            isPublic={profileIsPublic}
          />
        ) : null}

        {/* 이탈 위험 모달 */}
        <Modal visible={churnModal} transparent animationType="slide" onRequestClose={() => setChurnModal(false)}>
          <View style={styles.modalOverlay}>
            <View style={[styles.modalSheet, { paddingBottom: Math.max(40, insets.bottom + 20) }]}>
              <View style={styles.modalHeader}>
                <View>
                  <Text style={styles.modalTitle}>최근 레슨이 없는 회원</Text>
                  <Text style={{ fontSize: 14, color: '#8B7355', marginTop: 2 }}>3주 이상 레슨 기록 없음</Text>
                </View>
                <TouchableOpacity onPress={() => setChurnModal(false)}>
                  <Ionicons name="close" size={22} color="#8B7355" />
                </TouchableOpacity>
              </View>
              {churnRiskList.length === 0 ? (
                <Text style={{ fontSize: 14, color: '#C4B49E', padding: 20, textAlign: 'center' }}>해당 회원이 없어요 🎉</Text>
              ) : (
                <FlatList
                  data={churnRiskList}
                  keyExtractor={item => item.id}
                  style={{ maxHeight: 400 }}
                  renderItem={({ item }) => (
                    <TouchableOpacity
                      style={styles.modalMemberRow}
                      onPress={() => { setChurnModal(false); router.push(`/members/${item.id}`); }}
                    >
                      <View style={styles.modalMemberAvatar}>
                        <Text style={styles.modalMemberAvatarText}>{item.name.slice(0, 1)}</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.modalMemberName}>{item.name}</Text>
                        <Text style={styles.modalMemberSub}>
                          {item.lastAttended ? `마지막 출석: ${item.lastAttended}` : '출석 기록 없음'}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color="#8B7355" />
                    </TouchableOpacity>
                  )}
                />
              )}
            </View>
          </View>
        </Modal>

        {/* 체험 회원 모달 */}
        <Modal visible={trialModal} transparent animationType="slide" onRequestClose={() => setTrialModal(false)}>
          <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setTrialModal(false)}>
            <View style={[styles.modalSheet, { paddingBottom: Math.max(40, insets.bottom + 20) }]} onStartShouldSetResponder={() => true}>
              <View style={styles.modalHeader}>
                <View>
                  <Text style={styles.modalTitle}>체험 중 회원</Text>
                  <Text style={{ fontSize: 14, color: '#8B7355', marginTop: 2 }}>정규 전환 후보 회원</Text>
                </View>
                <TouchableOpacity onPress={() => setTrialModal(false)}>
                  <Ionicons name="close" size={22} color="#8B7355" />
                </TouchableOpacity>
              </View>
              <FlatList
                data={trialMembers}
                keyExtractor={item => item.id}
                style={{ maxHeight: 400 }}
                ListEmptyComponent={<Text style={{ fontSize: 14, color: '#C4B49E', padding: 20, textAlign: 'center' }}>체험 회원이 없어요</Text>}
                renderItem={({ item }) => {
                  const daysSince = item.trial_started_at
                    ? Math.floor((Date.now() - new Date(item.trial_started_at).getTime()) / 86400000)
                    : null;
                  return (
                    <TouchableOpacity
                      style={styles.modalMemberRow}
                      onPress={() => { setTrialModal(false); router.push(`/members/${item.id}`); }}
                    >
                      <View style={[styles.modalMemberAvatar, { backgroundColor: '#D97706' }]}>
                        <Text style={styles.modalMemberAvatarText}>{item.name.slice(0, 1)}</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.modalMemberName}>{item.name}</Text>
                        <Text style={styles.modalMemberSub}>
                          {daysSince !== null ? `D+${daysSince}일` : '체험 중'} · {item.trial_lesson_count}회 진행
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color="#8B7355" />
                    </TouchableOpacity>
                  );
                }}
              />
            </View>
          </TouchableOpacity>
        </Modal>

      </ScrollView>

      {/* FAB */}
      {showChatHint && (
        <View style={[styles.chatHintBubble, { bottom: insets.bottom + FLOATING_TAB_BAR_SPACE + 84 }]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.chatHintText}>앱 사용법 외에도 드릴·테니스 이론 등</Text>
            <Text style={styles.chatHintText}>무엇이든 물어보세요</Text>
          </View>
          <TouchableOpacity onPress={dismissChatHint} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="close" size={16} color="#C0755A" />
          </TouchableOpacity>
        </View>
      )}
      <TouchableOpacity style={[styles.chatFab, { bottom: insets.bottom + FLOATING_TAB_BAR_SPACE + 16 }]} onPress={() => { dismissChatHint(); router.push('/(tabs)/chat'); }}>
        <Ionicons name="chatbubble-ellipses" size={24} color="#fff" />
      </TouchableOpacity>

      {/* 미납 회원 모달 */}
      <BottomSheetModal visible={unpaidModal} onClose={() => setUnpaidModal(false)}>
        <View style={styles.modalHeader}>
          <View>
            <Text style={styles.modalTitle}>미납 회원</Text>
            <Text style={{ fontSize: 14, color: '#8B7355', marginTop: 2 }}>잔여 0회 회원</Text>
          </View>
          <TouchableOpacity onPress={() => setUnpaidModal(false)}>
            <Ionicons name="close" size={22} color="#8B7355" />
          </TouchableOpacity>
        </View>
        {unpaidMemberList.length === 0 ? (
          <View style={{ padding: 40, alignItems: 'center' }}>
            <Ionicons name="checkmark-circle-outline" size={40} color="#C0755A" />
            <Text style={{ fontSize: 14, color: '#C4B49E', marginTop: 12 }}>미납 회원이 없어요 🎉</Text>
          </View>
        ) : (
          <ScrollView style={{ maxHeight: 400 }}>
            {unpaidMemberList.map(m => (
              <TouchableOpacity
                key={m.id}
                style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#EDE0D4', gap: 12 }}
                onPress={() => { setUnpaidModal(false); router.push(`/members/${m.id}`); }}
              >
                <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: '#EDE0D4', justifyContent: 'center', alignItems: 'center' }}>
                  <Text style={{ fontSize: 16, fontWeight: '800', color: '#3E2B22' }}>{m.name.slice(0,1)}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '700', color: '#3E2B22' }}>{m.name}</Text>
                  <Text style={{ fontSize: 14, color: '#8B7355', marginTop: 2 }}>{m.level} · 잔여 {m.remaining_credits}회</Text>
                </View>
                <View style={{ backgroundColor: '#EDE0D4', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 }}>
                  <Text style={{ fontSize: 14, fontWeight: '700', color: '#3E2B22' }}>0회</Text>
                </View>
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}
        <TouchableOpacity style={{ margin: 16, backgroundColor: '#C0755A', borderRadius: 10, paddingVertical: 12, alignItems: 'center' }} onPress={() => setUnpaidModal(false)}>
          <Text style={{ color: '#fff', fontWeight: '700', fontSize: 14 }}>닫기</Text>
        </TouchableOpacity>
      </BottomSheetModal>

      {/* 만료 예정 회원 모달 */}
      <BottomSheetModal visible={expiringModal} onClose={() => setExpiringModal(false)}>
        <View style={styles.modalHeader}>
          <View>
            <Text style={styles.modalTitle}>만료 예정 회원</Text>
            <Text style={{ fontSize: 14, color: '#8B7355', marginTop: 2 }}>잔여 1~2회 회원</Text>
          </View>
          <TouchableOpacity onPress={() => setExpiringModal(false)}>
            <Ionicons name="close" size={22} color="#8B7355" />
          </TouchableOpacity>
        </View>
        {expiringMemberList.length === 0 ? (
          <View style={{ padding: 40, alignItems: 'center' }}>
            <Ionicons name="checkmark-circle-outline" size={40} color="#C0755A" />
            <Text style={{ fontSize: 14, color: '#C4B49E', marginTop: 12 }}>만료 예정 회원이 없어요 🎉</Text>
          </View>
        ) : (
          <ScrollView style={{ maxHeight: 400 }}>
            {expiringMemberList.map(m => (
              <TouchableOpacity
                key={m.id}
                style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#EDE0D4', gap: 12 }}
                onPress={() => { setExpiringModal(false); router.push(`/members/${m.id}`); }}
              >
                <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: '#EDE0D4', justifyContent: 'center', alignItems: 'center' }}>
                  <Text style={{ fontSize: 16, fontWeight: '800', color: '#3E2B22' }}>{m.name.slice(0,1)}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '700', color: '#3E2B22' }}>{m.name}</Text>
                  <Text style={{ fontSize: 14, color: '#8B7355', marginTop: 2 }}>{m.level}</Text>
                </View>
                <View style={{ backgroundColor: '#EDE0D4', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 }}>
                  <Text style={{ fontSize: 14, fontWeight: '700', color: '#3E2B22' }}>잔여 {m.remaining_credits}회</Text>
                </View>
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}
        <TouchableOpacity style={{ margin: 16, backgroundColor: '#C0755A', borderRadius: 10, paddingVertical: 12, alignItems: 'center' }} onPress={() => setExpiringModal(false)}>
          <Text style={{ color: '#fff', fontWeight: '700', fontSize: 14 }}>닫기</Text>
        </TouchableOpacity>
      </BottomSheetModal>

      {/* 결석 바텀시트 */}
      <Modal visible={absenceModal} transparent animationType="slide" onRequestClose={() => setAbsenceModal(false)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setAbsenceModal(false)}>
          <View style={styles.modalSheet} onStartShouldSetResponder={() => true}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>결석 처리</Text>
              <TouchableOpacity onPress={() => setAbsenceModal(false)}>
                <Ionicons name="close" size={22} color="#8B7355" />
              </TouchableOpacity>
            </View>
            {absenceCard && (
              <View style={styles.modalMemberInfo}>
                <Ionicons name="person-circle-outline" size={20} color="#C0755A" />
                <Text style={styles.modalMemberName}>{absenceCard.memberName}</Text>
                <Text style={styles.modalMemberSub}>{absenceCard.startTime.slice(0, 5)} · {absenceCard.lessonPackageName}</Text>
              </View>
            )}
            <Text style={styles.modalSectionLabel}>결석 사유</Text>
            <View style={styles.optionGrid}>
              {ABSENCE_REASONS.map(r => (
                <TouchableOpacity
                  key={r}
                  style={[styles.optionChip, selectedReason === r && styles.optionChipActive]}
                  onPress={() => setSelectedReason(r)}
                >
                  <Text style={[styles.optionChipText, selectedReason === r && styles.optionChipTextActive]}>{r}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.modalSectionLabel}>처리 방식</Text>
            <View style={styles.deductionRow}>
              {DEDUCTION_TYPES.map(d => {
                const color = d === '정상차감' ? '#D9534F' : d === '보강예정' ? '#3B82F6' : '#22C55E';
                return (
                  <TouchableOpacity
                    key={d}
                    style={[styles.deductionChip, selectedDeduction === d && { backgroundColor: color, borderColor: color }]}
                    onPress={() => setSelectedDeduction(d)}
                  >
                    <Text style={[styles.deductionChipText, selectedDeduction === d && { color: '#fff' }]}>{d}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {selectedDeduction === '정상차감' && (
              <Text style={styles.deductionHint}>잔여 횟수 1회 차감됩니다</Text>
            )}
            {(selectedDeduction === '미차감' || selectedDeduction === '보강예정') && (
              <Text style={[styles.deductionHint, { color: '#3B82F6' }]}>잔여 횟수 차감 없이 결석 처리됩니다</Text>
            )}
            <TouchableOpacity
              style={[styles.saveBtn, (!selectedReason || !selectedDeduction || savingAbsence) && styles.saveBtnDis]}
              onPress={handleAbsenceSave}
              disabled={!selectedReason || !selectedDeduction || savingAbsence}
            >
              {savingAbsence
                ? <ActivityIndicator color="#fff" />
                : <Text style={styles.saveBtnText}>저장</Text>
              }
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* 레슨가능시간 툴팁 — 시계 아이콘 위치 안내 */}
      {availabilityHintModal && (
        <View style={[StyleSheet.absoluteFillObject, { zIndex: 100 }]}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setAvailabilityHintModal(false)} />
          <View style={[styles.hintTooltip, { top: insets.top + 62 }]}>
            <View style={styles.hintArrowUp} />
            <Text style={styles.hintTooltipTitle}>레슨 가능 시간 설정</Text>
            <Text style={styles.hintTooltipBody}>
              위 시계 버튼에서 요일별 레슨 가능 시간을 설정할 수 있어요. 회원 앱에서 코치님의 시간대를 보고 신청해요.
            </Text>
            <View style={styles.hintTooltipBtns}>
              <TouchableOpacity
                style={styles.hintTooltipPrimaryBtn}
                onPress={() => { setAvailabilityHintModal(false); router.push('/settings/availability'); }}
              >
                <Text style={styles.hintTooltipPrimaryBtnText}>설정하기</Text>
                <Ionicons name="arrow-forward" size={13} color="#C0755A" />
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setAvailabilityHintModal(false)}>
                <Text style={styles.hintTooltipDismissText}>나중에</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  screenWrapper: { flex: 1, backgroundColor: '#F7F0E9' },
  container: { flex: 1, backgroundColor: '#F7F0E9' },

  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start',
    paddingHorizontal: 20, paddingBottom: 20, backgroundColor: '#F7F0E9',
  },
  headerDate: { fontSize: 13, color: '#95877E', fontWeight: '500', marginBottom: 8 },
  headerGreeting: { fontSize: 27, color: '#3E2B22', letterSpacing: -0.9 },
  headerGreetingBold: { fontFamily: 'Manrope_600SemiBold', fontWeight: '600', fontSize: 27, color: '#3E2B22', letterSpacing: -0.9 },
  headerGreetingLight: { fontFamily: 'Manrope_500Medium', fontWeight: '500', fontSize: 27, color: '#3E2B22', letterSpacing: -0.9 },
  headerSubtitle: { fontSize: 13, color: '#93847B', fontWeight: '400', marginTop: 4 },
  headerIcons: { flexDirection: 'row', gap: 8, marginTop: 6 },
  iconBtn: { padding: 8, borderRadius: 20, backgroundColor: 'rgba(62,43,34,0.08)' },

  todayBannerCard: {
    marginHorizontal: 16, marginBottom: 14,
    backgroundColor: '#C0755A', borderRadius: 20,
    padding: 20, flexDirection: 'row', alignItems: 'center',
    overflow: 'hidden',
  },
  todayBannerLeft: { flex: 1 },
  todayBannerLabel: { fontSize: 13, color: 'rgba(255,255,255,0.8)', fontWeight: '600', marginBottom: 4 },
  todayBannerDate: { fontSize: 12, color: 'rgba(255,255,255,0.65)', fontWeight: '400', marginBottom: 14, textAlign: 'right' },
  todayBannerCount: { fontSize: 40, fontWeight: '800', color: '#fff', marginBottom: 6 },
  todayBannerFirst: { fontSize: 14, color: 'rgba(255,255,255,0.85)', fontWeight: '500' },
  todayBannerRight: { marginLeft: 12, alignItems: 'flex-end', justifyContent: 'space-between' },

  statsRow3: { flexDirection: 'row', marginHorizontal: 16, gap: 8, marginBottom: 14 },
  stat3Card: {
    flex: 1, backgroundColor: '#fff', borderRadius: 16,
    padding: 14, alignItems: 'center',
    borderWidth: 1, borderColor: '#EDE0D4',
  },
  stat3CardAlert: { borderColor: '#FCA5A5', backgroundColor: '#FFF5F5' },
  stat3CardWarn: { borderColor: '#FCD34D', backgroundColor: '#FFFBF0' },
  stat3Value: { fontSize: 26, fontWeight: '800', color: '#3E2B22', marginBottom: 4 },
  stat3Label: { fontSize: 12, color: '#8B7355', fontWeight: '500' },

  alertCard: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    marginHorizontal: 16, marginBottom: 8,
    backgroundColor: '#fff', borderRadius: 16,
    paddingHorizontal: 14, paddingVertical: 13,
    borderWidth: 1, borderColor: '#EDE0D4',
  },
  alertIconWrap: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  alertTitle: { fontSize: 14, fontWeight: '700', color: '#3E2B22' },
  alertSub: { fontSize: 12, color: '#8B7355', marginTop: 2 },
  alertCardHighlight: { borderColor: '#C0755A', borderWidth: 1.5 },
  unreadDot: {
    position: 'absolute', top: -2, right: -2,
    width: 8, height: 8, borderRadius: 4, backgroundColor: '#C0755A',
  },
  notifBadge: {
    position: 'absolute', top: -4, right: -4,
    minWidth: 16, height: 16, borderRadius: 8,
    backgroundColor: '#C0755A',
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 3,
  },
  notifBadgeText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  inquiryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 },
  inquiryChip: { fontSize: 11, fontWeight: '600', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8 },
  inquiryChipNew: { backgroundColor: '#FCE8E0', color: '#C0755A' },
  inquiryChipConsulting: { backgroundColor: '#E8F0FE', color: '#4A6FA5' },
  inquiryChipTrial: { backgroundColor: '#E8F5E8', color: '#3A7D44' },

  aiCard: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: '#FBF2EF', borderRadius: 16,
    padding: 14, marginHorizontal: 16, marginTop: 6, marginBottom: 22,
    borderWidth: 1, borderColor: '#EDE0D4',
  },
  aiCardLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  aiIconWrap: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#EDE0D4', alignItems: 'center', justifyContent: 'center' },
  aiCardTitle: { fontSize: 14, fontWeight: '700', color: '#3E2B22' },
  aiCardDesc: { fontSize: 13, color: '#8B7355', marginTop: 2 },
  proBadge: { backgroundColor: '#3E2B22', borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },
  proBadgeText: { color: '#fff', fontSize: 11, fontWeight: '800', letterSpacing: 1 },

  sectionHeader: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    marginHorizontal: 16, marginBottom: 10,
  },
  sectionTitle: { fontSize: 17, fontWeight: '700', color: '#3E2B22' },

  lessonCardsList: { paddingHorizontal: 16, marginBottom: 16 },
  lessonCard: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff',
    borderRadius: 16, padding: 14, marginBottom: 8,
    borderWidth: 1, borderColor: '#EDE0D4',
  },
  lessonCardAttended: { backgroundColor: '#F2F2F2', borderColor: '#C8C4C0' },
  lessonCardAbsent: { backgroundColor: '#fff1f2', borderColor: '#fecdd3' },
  lessonTimeBadge: { marginRight: 4, minWidth: 52, justifyContent: 'center' },
  lessonTimeDivider: { width: 1, alignSelf: 'stretch', backgroundColor: '#D9CFC7', marginHorizontal: 8 },
  lessonTimeText: { fontSize: 15, fontWeight: '700', color: '#3E2B22' },
  lessonInfo: { flex: 1 },
  lessonMemberName: { fontSize: 15, fontWeight: '700', color: '#3E2B22' },
  levelBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  levelText: { fontSize: 11, fontWeight: '600' },
  lessonPackageName: { fontSize: 13, color: '#8B7355', marginBottom: 4 },
  creditsText: { fontSize: 13, fontWeight: '500' },
  deductionBadge: { backgroundColor: '#fee2e2', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 8 },
  deductionBadgeText: { fontSize: 12, color: '#D9534F', fontWeight: '700' },

  attendBtns: { flexDirection: 'row', gap: 6, marginLeft: 10 },
  attendBtn: {
    width: 52, minHeight: 48, paddingVertical: 8, borderRadius: 12,
    borderWidth: 1.5, borderColor: '#C0755A',
    justifyContent: 'center', alignItems: 'center', backgroundColor: 'transparent',
  },
  attendBtnActive: { backgroundColor: '#C0755A', borderColor: '#C0755A' },
  attendBtnLabel: { fontSize: 11, fontWeight: '700', color: '#C0755A' },
  absentBtn: {
    width: 52, minHeight: 48, paddingVertical: 8, borderRadius: 12,
    borderWidth: 1.5, borderColor: '#EF4444',
    justifyContent: 'center', alignItems: 'center', backgroundColor: 'transparent',
  },
  absentBtnActive: { backgroundColor: '#EF4444', borderColor: '#EF4444' },
  absentBtnLabel: { fontSize: 11, fontWeight: '700', color: '#D9534F' },

  emptyCard: {
    alignItems: 'center', backgroundColor: '#fff', borderRadius: 18,
    marginHorizontal: 16, padding: 40, marginBottom: 16,
    borderWidth: 1, borderColor: '#EDE0D4',
  },
  emptyText: { fontSize: 14, color: '#8B7355', fontWeight: '500', marginTop: 12, marginBottom: 16 },
  addLessonBtn: {
    backgroundColor: '#C0755A', paddingHorizontal: 20, paddingVertical: 10, borderRadius: 10,
  },
  addLessonBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },

  autoGenBanner: {
    backgroundColor: '#FBF2EF', borderRadius: 16,
    marginHorizontal: 16, padding: 14, marginBottom: 12,
    borderWidth: 1, borderColor: '#EDE0D4',
  },
  autoGenHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  autoGenTitle: { fontSize: 15, fontWeight: '700', color: '#3E2B22' },
  autoGenItem: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  autoGenTime: { fontSize: 14, fontWeight: '700', color: '#3E2B22', minWidth: 44 },
  autoGenName: { fontSize: 14, color: '#3E2B22', fontWeight: '500' },
  autoGenBtn: { marginTop: 10, backgroundColor: '#C0755A', borderRadius: 10, padding: 10, alignItems: 'center' },
  autoGenBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },

  chatHintBubble: {
    position: 'absolute', right: 12,
    backgroundColor: '#fff', borderRadius: 12, padding: 12,
    flexDirection: 'row', alignItems: 'flex-start', gap: 8,
    maxWidth: 260, borderWidth: 1, borderColor: '#EDE0D4',
    shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 3,
  },
  chatHintText: { fontSize: 13, color: '#8B7355', lineHeight: 20 },
  chatFab: {
    position: 'absolute', right: 20,
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: '#C0755A', justifyContent: 'center', alignItems: 'center',
    shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 5,
  },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 40 },
  modalHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 16,
    borderBottomWidth: 1, borderBottomColor: '#EDE0D4',
  },
  modalTitle: { fontSize: 17, fontWeight: '700', color: '#3E2B22' },
  modalMemberInfo: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 20, paddingVertical: 12,
    backgroundColor: '#F7F0E9', marginHorizontal: 16, borderRadius: 12, marginTop: 12,
  },
  modalMemberName: { fontSize: 15, fontWeight: '700', color: '#3E2B22' },
  modalMemberSub: { fontSize: 13, color: '#8B7355', marginLeft: 2 },
  modalSectionLabel: { fontSize: 13, fontWeight: '700', color: '#8B7355', marginTop: 16, marginBottom: 8, marginHorizontal: 20 },
  optionGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginHorizontal: 20 },
  optionChip: {
    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20,
    backgroundColor: '#F7F0E9', borderWidth: 1.5, borderColor: '#EDE0D4',
  },
  optionChipActive: { backgroundColor: '#3E2B22', borderColor: '#3E2B22' },
  optionChipText: { fontSize: 13, fontWeight: '600', color: '#8B7355' },
  optionChipTextActive: { color: '#fff' },
  deductionRow: { flexDirection: 'row', gap: 8, marginHorizontal: 20 },
  deductionChip: {
    flex: 1, paddingVertical: 12, borderRadius: 10, alignItems: 'center',
    backgroundColor: '#F7F0E9', borderWidth: 1.5, borderColor: '#EDE0D4',
  },
  deductionChipText: { fontSize: 13, fontWeight: '700', color: '#8B7355' },
  deductionHint: { fontSize: 13, color: '#D9534F', marginHorizontal: 20, marginTop: 8, fontWeight: '500' },
  saveBtn: {
    margin: 16, marginTop: 20, backgroundColor: '#C0755A',
    borderRadius: 12, paddingVertical: 14, alignItems: 'center',
  },
  saveBtnDis: { backgroundColor: '#C4B49E' },
  saveBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },

  modalMemberRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 20, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: '#EDE0D4',
  },
  modalMemberAvatar: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: '#C0755A', alignItems: 'center', justifyContent: 'center',
  },
  modalMemberAvatarText: { fontSize: 14, fontWeight: '800', color: '#fff' },
  interestRegBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: '#C0755A' },
  interestRegBtnText: { fontSize: 13, fontWeight: '700', color: '#fff' },
  interestDismissBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: '#F7F0E9', borderWidth: 1, borderColor: '#EDE0D4' },
  interestDismissBtnText: { fontSize: 13, fontWeight: '600', color: '#8B7355' },

  hintTooltip: {
    position: 'absolute', right: 8, width: 230,
    backgroundColor: '#fff', borderRadius: 16, padding: 14,
    borderWidth: 1, borderColor: '#EDE0D4',
    shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 8,
  },
  hintArrowUp: {
    position: 'absolute', top: -8, right: 50,
    width: 14, height: 14, backgroundColor: '#fff',
    borderTopWidth: 1, borderLeftWidth: 1, borderColor: '#EDE0D4',
    transform: [{ rotate: '45deg' }],
  },
  hintTooltipTitle: { fontSize: 14, fontWeight: '800', color: '#3E2B22', marginBottom: 6 },
  hintTooltipBody: { fontSize: 13, color: '#8B7355', lineHeight: 19, marginBottom: 12 },
  hintTooltipBtns: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  hintTooltipPrimaryBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FBF2EF', borderRadius: 8, paddingVertical: 7, paddingHorizontal: 12 },
  hintTooltipPrimaryBtnText: { fontSize: 13, fontWeight: '700', color: '#C0755A' },
  hintTooltipDismissText: { fontSize: 13, color: '#C4B49E', fontWeight: '500' },
});
