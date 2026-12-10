import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// verify_jwt=true: 동승자는 먼저 소셜/이메일 로그인 후 이 함수를 호출
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const ERROR_MESSAGES: Record<string, { status: number; message: string }> = {
  invalid_code:      { status: 404, message: '유효하지 않은 초대 코드입니다.\n관리자에게 확인해주세요.' },
  code_used:         { status: 409, message: '이미 사용된 초대 코드입니다.\n관리자에게 새 코드를 요청해주세요.' },
  code_expired:      { status: 410, message: '만료된 초대 코드입니다.\n관리자에게 새 코드를 요청해주세요.' },
  limit_exceeded:    { status: 429, message: '초대 코드 입력 횟수를 초과했습니다.\n관리자에게 새 코드를 요청해주세요.' },
  account_inactive:  { status: 403, message: '비활성화된 동승자 계정입니다. 관리자에게 문의해주세요.' },
  too_many_attempts: { status: 429, message: '입력 시도가 너무 많습니다. 1시간 후 다시 시도해주세요.' },
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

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

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    // 호출자 user_id 추출
    const userClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user }, error: userErr } = await userClient.auth.getUser()
    if (userErr || !user) {
      return new Response(
        JSON.stringify({ error: 'invalid_token' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 사용자별 입력 횟수 제한 (존재하지 않는 코드 포함 — 시간당 10회)
    const { data: rateCheck, error: rateErr } = await admin.rpc('check_and_log_attempt', {
      p_code_type: 'companion',
      p_user_id: user.id,
      p_ip_address: null,  // 인증 사용자는 user_id 기준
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

    // 원자적 활성화 (FOR UPDATE 잠금 — 동시성 안전)
    const { data: result, error: rpcErr } = await admin.rpc('activate_companion', {
      p_code: code,
      p_user_id: user.id,
    })

    if (rpcErr) {
      console.error('activate_companion rpc error:', rpcErr)
      return new Response(
        JSON.stringify({ error: 'db_error', message: '서버 오류가 발생했습니다.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (result?.already_activated) {
      return new Response(
        JSON.stringify({ already_activated: true }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (result?.error) {
      const info = ERROR_MESSAGES[result.error] ?? { status: 400, message: '오류가 발생했습니다.' }
      return new Response(
        JSON.stringify({ error: result.error, message: info.message }),
        { status: info.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    return new Response(
      JSON.stringify({ success: true }),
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
