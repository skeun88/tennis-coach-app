import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

type StrokeKey = 'forehand' | 'backhand' | 'serve' | 'volley' | 'footwork' | 'rally';
const VALID_STROKES: StrokeKey[] = ['forehand', 'backhand', 'serve', 'volley', 'footwork', 'rally'];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

function isValidNtrpLevel(v: unknown): v is number {
  if (typeof v !== 'number' || !isFinite(v)) return false;
  if (v < 1.0 || v > 5.0) return false;
  // 0.1 단위 검증: 소수점 1자리 이하만 허용
  if (Math.round(v * 10) !== v * 10) return false;
  return true;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Unauthorized' }, 401);

    // 코치 JWT 검증 — 요청 본문의 coach_id는 신뢰하지 않음
    const supabaseUser = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    );
    const { data: { user }, error: userError } = await supabaseUser.auth.getUser();
    if (userError || !user) return json({ error: 'Unauthorized' }, 401);

    const body = await req.json();
    const { member_id, levels } = body as { member_id: string; levels: Record<string, unknown> };

    if (!member_id || typeof member_id !== 'string') {
      return json({ error: 'member_id required' }, 400);
    }
    if (!levels || typeof levels !== 'object') {
      return json({ error: 'levels required' }, 400);
    }

    // 6개 동작 모두 존재하는지 확인
    for (const stroke of VALID_STROKES) {
      if (!(stroke in levels)) {
        return json({ error: `Missing stroke: ${stroke}` }, 400);
      }
    }

    // 각 동작 값 검증: 0.1 단위, 1.0~5.0 범위, 유효한 동작 이름
    const cleanedLevels: Record<StrokeKey, number> = {} as Record<StrokeKey, number>;
    for (const [stroke, value] of Object.entries(levels)) {
      if (!(VALID_STROKES as string[]).includes(stroke)) {
        return json({ error: `Invalid stroke: ${stroke}` }, 400);
      }
      if (!isValidNtrpLevel(value)) {
        return json({ error: `Invalid level for ${stroke}: ${value} (must be 1.0–5.0, 0.1 unit)` }, 400);
      }
      cleanedLevels[stroke as StrokeKey] = value as number;
    }

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // 코치 권한 확인: members.coach_id = auth.uid()
    const { data: member, error: memberError } = await supabaseAdmin
      .from('members')
      .select('id, coach_id')
      .eq('id', member_id)
      .single();

    if (memberError || !member) return json({ error: 'Member not found' }, 404);
    if (member.coach_id !== user.id) return json({ error: 'Forbidden' }, 403);

    // 기존 레벨 조회 (초기 설정 vs 수정 판단)
    const { data: existingRows } = await supabaseAdmin
      .from('member_stroke_levels')
      .select('stroke')
      .eq('member_id', member_id);

    const source = (existingRows ?? []).length > 0 ? 'coach_edited' : 'coach_initial';

    // RPC 호출 — member_stroke_levels upsert + level_evidence insert 원자적 처리
    const { error: rpcError } = await supabaseAdmin.rpc('set_member_stroke_levels', {
      p_member_id: member_id,
      p_coach_id: user.id,
      p_levels: cleanedLevels,
      p_source: source,
    });

    if (rpcError) {
      console.error('set_member_stroke_levels rpc error:', rpcError);
      return json({ error: rpcError.message }, 500);
    }

    return json({ ok: true, source, member_id });
  } catch (err) {
    console.error('set-member-levels error:', err);
    return json({ error: 'Internal server error' }, 500);
  }
});
