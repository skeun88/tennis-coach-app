import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// verify_jwt=true: 동승자는 먼저 소셜 로그인 후 이 함수를 호출
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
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

    // 이미 활성화된 동승자인지 확인
    const { data: existing } = await admin
      .from('companion_profiles')
      .select('id, is_active')
      .eq('user_id', user.id)
      .maybeSingle()

    if (existing) {
      if (!existing.is_active) {
        return new Response(
          JSON.stringify({ error: 'account_inactive', message: '비활성화된 동승자 계정입니다. 관리자에게 문의해주세요.' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
      }
      return new Response(
        JSON.stringify({ already_activated: true }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 초대코드 조회
    const { data: inviteRow, error: codeErr } = await admin
      .from('companion_invite_codes')
      .select('id, is_used, expires_at, attempt_count, max_attempts')
      .eq('code', code)
      .maybeSingle()

    if (codeErr || !inviteRow) {
      return new Response(
        JSON.stringify({ error: 'invalid_code', message: '유효하지 않은 초대 코드입니다.\n관리자에게 다시 확인해주세요.' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 입력 횟수 초과 확인
    if (inviteRow.attempt_count >= inviteRow.max_attempts) {
      return new Response(
        JSON.stringify({ error: 'limit_exceeded', message: '입력 횟수를 초과했습니다. 관리자에게 새 코드를 요청해주세요.' }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (inviteRow.is_used) {
      // 실패 시도 카운트 증가
      await admin
        .from('companion_invite_codes')
        .update({ attempt_count: inviteRow.attempt_count + 1 })
        .eq('id', inviteRow.id)
      return new Response(
        JSON.stringify({ error: 'code_used', message: '이미 사용된 초대 코드입니다.' }),
        { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (inviteRow.expires_at && new Date(inviteRow.expires_at) < new Date()) {
      await admin
        .from('companion_invite_codes')
        .update({ attempt_count: inviteRow.attempt_count + 1 })
        .eq('id', inviteRow.id)
      return new Response(
        JSON.stringify({ error: 'code_expired', message: '만료된 초대 코드입니다. 관리자에게 새 코드를 요청해주세요.' }),
        { status: 410, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // companion_profiles 생성
    const { error: insertErr } = await admin
      .from('companion_profiles')
      .insert({
        user_id: user.id,
        invite_code_id: inviteRow.id,
        is_active: true,
      })

    if (insertErr) {
      console.error('Insert companion_profiles error:', insertErr)
      return new Response(
        JSON.stringify({ error: 'db_error', message: '활성화 처리 중 오류가 발생했습니다.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 코드 사용 완료 처리
    await admin
      .from('companion_invite_codes')
      .update({ is_used: true, used_by: user.id, used_at: new Date().toISOString() })
      .eq('id', inviteRow.id)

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
