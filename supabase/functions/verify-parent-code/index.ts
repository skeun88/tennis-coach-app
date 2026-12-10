import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// verify_jwt=false: 미로그인 학부모가 초대코드로 계정을 생성/로그인하는 공개 엔드포인트
// 학부모 계정은 회원(members) 계정과 완전히 독립된 별도 synthetic 계정

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const ERROR_MESSAGES: Record<string, { status: number; message: string }> = {
  invalid_code:      { status: 404, message: '유효하지 않은 초대 코드입니다.\n관리자에게 확인해주세요.' },
  code_used:         { status: 409, message: '이미 사용된 초대 코드입니다.' },
  code_expired:      { status: 410, message: '만료된 초대 코드입니다.\n관리자에게 새 코드를 요청해주세요.' },
  limit_exceeded:    { status: 429, message: '초대 코드 입력 횟수를 초과했습니다.\n관리자에게 새 코드를 요청해주세요.' },
  too_many_attempts: { status: 429, message: '입력 시도가 너무 많습니다. 잠시 후 다시 시도해주세요.' },
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // IP 주소 추출 (미인증 사용자 rate limiting용)
    const ipAddress =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
      req.headers.get('x-real-ip') ??
      null

    const { invite_code } = await req.json()
    if (!invite_code || typeof invite_code !== 'string') {
      return new Response(
        JSON.stringify({ error: 'invite_code_required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const code = invite_code.trim().toUpperCase()
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    // IP 기준 입력 횟수 제한 (존재하지 않는 코드 포함 — 시간당 10회)
    const { data: rateCheck, error: rateErr } = await admin.rpc('check_and_log_attempt', {
      p_code_type: 'parent',
      p_user_id: null,       // 미인증 — IP 기준
      p_ip_address: ipAddress,
      p_attempted_code: code,
      p_max_per_hour: 10,
    })

    if (rateErr) {
      console.error('check_and_log_attempt error:', rateErr)
      // rate limit 오류는 무시하고 진행 (가용성 우선)
    } else if (rateCheck?.error === 'too_many_attempts') {
      const info = ERROR_MESSAGES.too_many_attempts
      return new Response(
        JSON.stringify({ error: 'too_many_attempts', message: info.message }),
        { status: info.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 코드 사전 검증 (읽기 전용 — 사용자 생성 전)
    const { data: validateResult, error: validateErr } = await admin.rpc('validate_parent_invite_code', {
      p_code: code,
    })

    if (validateErr) {
      console.error('validate_parent_invite_code error:', validateErr)
      return new Response(
        JSON.stringify({ error: 'db_error', message: '서버 오류가 발생했습니다.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (validateResult?.error) {
      const info = ERROR_MESSAGES[validateResult.error] ?? { status: 400, message: '오류가 발생했습니다.' }
      return new Response(
        JSON.stringify({ error: validateResult.error, message: info.message }),
        { status: info.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 학부모 전용 synthetic 계정 생성 (회원과 이메일 패턴 구분)
    // 회원: invite_<code>@kerri.app
    // 학부모: parent_<code>@kerri.app
    const syntheticEmail = `parent_${code.toLowerCase()}@kerri.app`
    const salt = Deno.env.get('INVITE_CODE_SALT') ?? 'kerri-tennis-2024'
    const syntheticPassword = `parent_${code}::${salt}`

    const { error: createErr } = await admin.auth.admin.createUser({
      email: syntheticEmail,
      password: syntheticPassword,
      email_confirm: true,
      user_metadata: { invite_code: code, role: 'parent' },
    })

    if (createErr && !createErr.message?.toLowerCase().includes('already')) {
      console.error('createUser error:', createErr)
      return new Response(
        JSON.stringify({ error: 'create_error', message: createErr.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 세션 발급 (신규 or 기존 계정 모두)
    const anonClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
    const { data: signInData, error: signInErr } = await anonClient.auth.signInWithPassword({
      email: syntheticEmail,
      password: syntheticPassword,
    })

    if (signInErr || !signInData?.session) {
      console.error('signInWithPassword error:', signInErr)
      return new Response(
        JSON.stringify({ error: 'auth_error', message: '인증 오류가 발생했습니다.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const userId = signInData.user.id

    // 이미 활성화된 학부모인지 확인
    const { data: existing } = await admin
      .from('parent_profiles')
      .select('is_active')
      .eq('user_id', userId)
      .maybeSingle()

    if (existing?.is_active) {
      return new Response(
        JSON.stringify({ session: signInData.session }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 원자적 활성화 (FOR UPDATE 잠금 — 동시성 안전)
    const { data: activateResult, error: activateErr } = await admin.rpc('activate_parent', {
      p_code: code,
      p_user_id: userId,
    })

    if (activateErr) {
      console.error('activate_parent rpc error:', activateErr)
      return new Response(
        JSON.stringify({ error: 'activation_error', message: '활성화 처리 중 오류가 발생했습니다.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (activateResult?.error) {
      const info = ERROR_MESSAGES[activateResult.error] ?? { status: 400, message: '오류가 발생했습니다.' }
      return new Response(
        JSON.stringify({ error: activateResult.error, message: info.message }),
        { status: info.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    return new Response(
      JSON.stringify({ session: signInData.session }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )

  } catch (e) {
    console.error('Unexpected error:', e)
    return new Response(
      JSON.stringify({ error: 'internal_error', message: String(e) }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
