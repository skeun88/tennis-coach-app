// supabase/functions/enroll-kids-class/index.ts
// JWT required: 학부모(auth user)가 아이를 키즈 반에 등록
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const NOSTORE = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' }

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
// Karen이 Supabase 대시보드에서 설정: Functions → enroll-kids-class → Secrets
// KIDS_COACH_ID = aaaaaaaa-0000-4000-8000-000000000001  (migration으로 생성된 키즈 플레이스홀더)
const KIDS_COACH_ID = Deno.env.get('KIDS_COACH_ID') ?? 'aaaaaaaa-0000-4000-8000-000000000001'

const json = (o: unknown, s: number) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...CORS, ...NOSTORE } })

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  if (!SUPABASE_URL || !SERVICE) return json({ error: 'unavailable' }, 503)
  if (!KIDS_COACH_ID) { console.error('KIDS_COACH_ID not set'); return json({ error: 'unavailable' }, 503) }

  // JWT 인증
  const authHeader = req.headers.get('authorization')
  if (!authHeader?.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401)
  const token = authHeader.slice(7)

  const admin = createClient(SUPABASE_URL, SERVICE, { auth: { persistSession: false } })
  const userClient = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
    auth: { persistSession: false },
    global: { headers: { authorization: `Bearer ${token}` } },
  })
  const { data: { user }, error: authErr } = await userClient.auth.getUser()
  if (authErr || !user) return json({ error: 'unauthorized' }, 401)

  const rawBody = await req.text()
  if (rawBody.length > 4096) return json({ error: 'payload_too_large' }, 413)
  let body: any
  try { body = JSON.parse(rawBody || '{}') } catch { return json({ error: 'bad_request' }, 400) }

  const class_id: string = body.class_id
  const child_name: string = body.child_name
  const child_grade: number = body.child_grade
  const school: string = body.school ?? ''
  const acquisition_channel: string = body.acquisition_channel ?? 'direct'

  if (typeof class_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(class_id)) return json({ error: 'invalid_class_id' }, 400)
  if (typeof child_name !== 'string' || child_name.trim().length < 1 || child_name.trim().length > 60) return json({ error: 'invalid_name' }, 400)
  if (typeof child_grade !== 'number' || child_grade < 1 || child_grade > 6) return json({ error: 'invalid_grade' }, 400)

  // 1. 반 존재 + 활성 확인
  const { data: klass, error: klassErr } = await admin
    .from('kids_classes')
    .select('id, name, max_members, is_active')
    .eq('id', class_id)
    .eq('is_active', true)
    .maybeSingle()
  if (klassErr) { console.error('db: class lookup', klassErr.message); return json({ error: 'unavailable' }, 503) }
  if (!klass) return json({ error: 'class_not_found' }, 404)

  // 2. 정원 확인
  if (klass.max_members) {
    const { count: enrolled } = await admin
      .from('kids_class_members')
      .select('id', { count: 'exact', head: true })
      .eq('class_id', class_id)
      .eq('is_active', true)
    if ((enrolled ?? 0) >= klass.max_members) return json({ error: 'class_full' }, 409)
  }

  // 3. 중복 등록 확인 (같은 학부모가 같은 반에 이미 등록된 아이가 있는지)
  const { data: existing } = await admin
    .from('members')
    .select('id')
    .eq('auth_user_id', user.id)
    .eq('app_variant', 'kids')
    .maybeSingle()
  if (existing) {
    const { data: alreadyEnrolled } = await admin
      .from('kids_class_members')
      .select('id')
      .eq('member_id', existing.id)
      .eq('class_id', class_id)
      .eq('is_active', true)
      .maybeSingle()
    if (alreadyEnrolled) return json({ error: 'already_enrolled' }, 409)
  }

  // 4. 학부모 전화번호 가져오기 (auth user의 phone)
  const parentPhone = user.phone ?? ''

  // 5. members row 생성 (아이 정보)
  const { data: newMember, error: memberErr } = await admin
    .from('members')
    .insert({
      coach_id: KIDS_COACH_ID,
      auth_user_id: user.id,
      name: child_name.trim(),
      phone: parentPhone,
      grade: child_grade,
      school: school.trim() || null,
      app_variant: 'kids',
      acquisition_channel: acquisition_channel,
      onboarding_completed: true,
      is_active: true,
      level: '키즈',
    })
    .select('id')
    .single()
  if (memberErr) { console.error('db: member insert', memberErr.message); return json({ error: 'unavailable' }, 503) }

  // 6. 반 등록
  const { error: enrollErr } = await admin
    .from('kids_class_members')
    .insert({ class_id, member_id: newMember.id })
  if (enrollErr) {
    // rollback: member 삭제
    await admin.from('members').delete().eq('id', newMember.id)
    console.error('db: enrollment insert', enrollErr.message)
    return json({ error: 'unavailable' }, 503)
  }

  // 7. 결제 레코드 생성 (미납, 계좌이체)
  const nextMonth = new Date()
  nextMonth.setMonth(nextMonth.getMonth() + 1)
  const dueDate = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}-01`
  await admin.from('payments').insert({
    coach_id: KIDS_COACH_ID,
    member_id: newMember.id,
    amount: 190000,
    paid_amount: 0,
    due_date: dueDate,
    status: '미납',
    description: `${klass.name} 수강료`,
    payment_method: 'bank_transfer',
    payment_channel: 'kids',
  })

  return json({
    enrollment_id: newMember.id,
    class_name: klass.name,
    member_id: newMember.id,
  }, 201)
})
