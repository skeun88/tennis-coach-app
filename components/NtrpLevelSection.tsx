import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity,
  ActivityIndicator, Alert,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../lib/supabase';
import { Colors, Radius, Shadow } from '../lib/theme';

type StrokeKey = 'forehand' | 'backhand' | 'serve' | 'volley' | 'footwork' | 'rally';

const STROKES: { key: StrokeKey; label: string }[] = [
  { key: 'forehand', label: '포핸드' },
  { key: 'backhand', label: '백핸드' },
  { key: 'serve', label: '서브' },
  { key: 'volley', label: '발리' },
  { key: 'footwork', label: '풋워크' },
  { key: 'rally', label: '랠리' },
];

const NTRP_STEPS = [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0];

type StrokeLevelRow = {
  stroke: StrokeKey;
  level: number;
  source: string;
  certified_at: string | null;
};

type Props = {
  memberId: string;
};

export default function NtrpLevelSection({ memberId }: Props) {
  const [levels, setLevels] = useState<Partial<Record<StrokeKey, StrokeLevelRow>>>({});
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<StrokeKey, number>>({} as Record<StrokeKey, number>);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await (supabase as any)
        .from('member_stroke_levels')
        .select('stroke, level, source, certified_at')
        .eq('member_id', memberId);
      if (!error && data) {
        const map: Partial<Record<StrokeKey, StrokeLevelRow>> = {};
        for (const row of data as StrokeLevelRow[]) {
          map[row.stroke] = row;
        }
        setLevels(map);
      }
    } catch {
      // 테이블 미생성 상태 무시
    }
    setLoading(false);
  }, [memberId]);

  useEffect(() => { load(); }, [load]);

  function startEdit() {
    const d = {} as Record<StrokeKey, number>;
    for (const { key } of STROKES) {
      d[key] = levels[key]?.level ?? 2.0;
    }
    setDraft(d);
    setEditing(true);
  }

  function stepLevel(stroke: StrokeKey, dir: 1 | -1) {
    setDraft(prev => {
      const cur = prev[stroke] ?? 2.0;
      const idx = NTRP_STEPS.indexOf(cur);
      const clamped = Math.max(0, Math.min(NTRP_STEPS.length - 1, idx + dir));
      return { ...prev, [stroke]: NTRP_STEPS[clamped] };
    });
  }

  async function save() {
    setSaving(true);
    const hasExisting = Object.keys(levels).length > 0;
    const rows = STROKES.map(({ key }) => ({
      member_id: memberId,
      stroke: key,
      level: draft[key],
      source: hasExisting ? 'coach_edited' : 'coach_initial',
      updated_at: new Date().toISOString(),
    }));
    try {
      const { error } = await (supabase as any)
        .from('member_stroke_levels')
        .upsert(rows, { onConflict: 'member_id,stroke' });
      if (error) {
        Alert.alert('저장 실패', error.message);
        return;
      }
    } catch (err: any) {
      Alert.alert('저장 실패', err?.message ?? '알 수 없는 오류');
      return;
    } finally {
      setSaving(false);
    }
    setEditing(false);
    load();
  }

  if (loading) {
    return (
      <View style={styles.card}>
        <ActivityIndicator color={Colors.primary} style={{ padding: 24 }} />
      </View>
    );
  }

  const hasLevels = Object.keys(levels).length > 0;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>NTRP 레벨</Text>
          <Text style={styles.subtitle}>1.0 ~ 5.0 · 0.5 단위</Text>
        </View>
        {!editing && (
          <TouchableOpacity style={styles.editBtn} onPress={startEdit}>
            <Ionicons
              name={hasLevels ? 'create-outline' : 'add-circle-outline'}
              size={15}
              color={Colors.primary}
            />
            <Text style={styles.editBtnText}>{hasLevels ? '수정' : '초기 설정'}</Text>
          </TouchableOpacity>
        )}
      </View>

      {!hasLevels && !editing && (
        <Text style={styles.empty}>
          {'초기 레벨을 설정하면\n회원 앱 성장 차트에 바로 반영됩니다.'}
        </Text>
      )}

      <View style={styles.table}>
        {STROKES.map(({ key, label }, i) => {
          const row = levels[key];
          const isCoach = row?.source === 'coach_initial'
            || row?.source === 'coach_confirmed'
            || row?.source === 'coach_edited';
          return (
            <View
              key={key}
              style={[styles.tableRow, i > 0 && styles.tableRowBorder]}
            >
              <View style={styles.rowLeft}>
                <Text style={styles.strokeLabel}>{label}</Text>
                {row && isCoach && (
                  <View style={styles.badge}>
                    <Ionicons name="checkmark-circle" size={11} color={Colors.primary} />
                    <Text style={styles.badgeText}>코치</Text>
                  </View>
                )}
                {row && row.source === 'ai' && (
                  <View style={[styles.badge, styles.badgeAi]}>
                    <Text style={[styles.badgeText, { color: Colors.mutedFg }]}>AI</Text>
                  </View>
                )}
              </View>

              {editing ? (
                <View style={styles.stepper}>
                  <TouchableOpacity
                    style={styles.stepBtn}
                    onPress={() => stepLevel(key, -1)}
                    disabled={draft[key] <= 1.0}
                  >
                    <Ionicons
                      name="remove"
                      size={18}
                      color={draft[key] <= 1.0 ? Colors.placeholder : Colors.primary}
                    />
                  </TouchableOpacity>
                  <Text style={styles.levelVal}>{(draft[key] ?? 2.0).toFixed(1)}</Text>
                  <TouchableOpacity
                    style={styles.stepBtn}
                    onPress={() => stepLevel(key, 1)}
                    disabled={draft[key] >= 5.0}
                  >
                    <Ionicons
                      name="add"
                      size={18}
                      color={draft[key] >= 5.0 ? Colors.placeholder : Colors.primary}
                    />
                  </TouchableOpacity>
                </View>
              ) : (
                <Text style={[styles.levelVal, !row && { color: Colors.placeholder }]}>
                  {row ? Number(row.level).toFixed(1) : '—'}
                </Text>
              )}
            </View>
          );
        })}
      </View>

      {editing && (
        <View style={styles.saveRow}>
          <TouchableOpacity style={styles.cancelBtn} onPress={() => setEditing(false)}>
            <Text style={styles.cancelText}>취소</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.saveBtn} onPress={save} disabled={saving}>
            {saving
              ? <ActivityIndicator size="small" color={Colors.white} />
              : <Text style={styles.saveText}>저장</Text>
            }
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.card,
    borderRadius: Radius.lg,
    padding: 16,
    marginHorizontal: 16,
    marginTop: 12,
    ...Shadow.sm,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 12,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.foreground,
  },
  subtitle: {
    fontSize: 11,
    color: Colors.mutedFg,
    marginTop: 2,
  },
  editBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.primaryLight,
    backgroundColor: Colors.primaryLight,
  },
  editBtnText: {
    fontSize: 12,
    color: Colors.primary,
    fontWeight: '500',
  },
  empty: {
    fontSize: 13,
    color: Colors.mutedFg,
    lineHeight: 20,
    marginBottom: 12,
    textAlign: 'center',
  },
  table: {
    gap: 0,
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 11,
  },
  tableRowBorder: {
    borderTopWidth: 1,
    borderTopColor: Colors.borderLight,
  },
  rowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  strokeLabel: {
    fontSize: 14,
    color: Colors.foreground,
    fontWeight: '500',
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.full,
    backgroundColor: Colors.primaryLight,
  },
  badgeAi: {
    backgroundColor: Colors.mutedBg,
  },
  badgeText: {
    fontSize: 10,
    color: Colors.primary,
    fontWeight: '500',
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  stepBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.sm,
    backgroundColor: Colors.mutedBg,
  },
  levelVal: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.foreground,
    minWidth: 36,
    textAlign: 'center',
  },
  saveRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 16,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.border,
    alignItems: 'center',
  },
  cancelText: {
    fontSize: 14,
    color: Colors.mutedFg,
    fontWeight: '500',
  },
  saveBtn: {
    flex: 2,
    paddingVertical: 11,
    borderRadius: Radius.md,
    backgroundColor: Colors.primary,
    alignItems: 'center',
  },
  saveText: {
    fontSize: 14,
    color: Colors.white,
    fontWeight: '600',
  },
});
