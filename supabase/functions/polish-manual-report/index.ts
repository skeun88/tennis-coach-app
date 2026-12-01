import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { CLAUDE_HAIKU } from '../_shared/models.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// 코치용 분석 도구 — lesson_plans 스키마와 동일한 구조
const PLAN_TOOL = {
  name: 'create_lesson_plan',
  description: '코치가 타이핑한 레슨 메모를 분석하여 AI 레슨 기록을 생성합니다.',
  input_schema: {
    type: 'object',
    properties: {
      ai_title: {
        type: 'string',
        description: '이번 레슨 핵심 주제 (5-8단어, 명사형으로 끝낼 것. 예: "포핸드 타점 교정 집중 레슨")',
      },
      summary: {
        type: 'string',
        description: '오늘 레슨 흐름 요약 (2문장 이내)',
      },
      session_goals: {
        type: 'string',
        description: '이번 레슨 핵심 목표 (1문장)',
      },
      improvement_points: {
        type: 'array',
        items: { type: 'string' },
        description: '주의 포인트 목록 (정확히 2항목, 각 1문장, 원인→교정법 형식)',
      },
      next_goals: {
        type: 'array',
        items: { type: 'string' },
        description: '다음 레슨 목표 목록 (정확히 2항목, 각 1문장)',
      },
      drill_suggestions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '드릴 이름' },
            purpose: { type: 'string', description: '목적 (1문장)' },
            method: { type: 'string', description: '실행 방법 (1문장)' },
            reps: { type: 'string', description: '횟수/시간' },
          },
          required: ['name', 'purpose', 'method', 'reps'],
        },
        description: '연습 드릴 추천 (정확히 2개)',
      },
      lesson_comparison: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            skill: { type: 'string', enum: ['forehand', 'backhand', 'serve', 'volley', 'footwork', 'rally'], description: '명확히 분류 가능한 기술만. 복합·애매한 경우 omit' },
            point: { type: 'string', description: '기술명 또는 짧은 변화 요약 (10자 이내)' },
            status: { type: 'string', enum: ['improved', 'maintained', 'needs_work', 'regressed'] },
            reason: { type: 'string', description: '근거 1문장. 없으면 빈 문자열' },
          },
          required: ['point', 'status', 'reason'],
        },
        description: '이전 레슨 대비 변화 (이전 기록 있을 때만 작성, 없으면 빈 배열)',
      },
    },
    required: ['ai_title', 'summary', 'session_goals', 'improvement_points', 'next_goals', 'drill_suggestions', 'lesson_comparison'],
  },
}

// 회원용 리포트 도구
const REPORT_TOOL = {
  name: 'create_member_report',
  description: '레슨 분석 결과를 회원에게 전달할 친근한 리포트로 변환합니다.',
  input_schema: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description: '오늘 레슨 전체 흐름 요약 (2-3문장, 회원 시각에서, 친근한 말투)',
      },
      achievements: {
        type: 'array',
        items: { type: 'string' },
        description: '오늘 잘한 점 / 발전한 점 (1-3개, 구체적으로, 긍정적 톤)',
      },
      improvement_points: {
        type: 'array',
        items: { type: 'string' },
        description: '개선할 점 (1-2개, 왜 중요한지 + 쉽게 설명)',
      },
      practice_plan: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '연습 이름' },
            description: { type: 'string', description: '집에서 혼자 할 수 있는 구체적인 연습 방법' },
            duration: { type: 'string', description: '1회 소요 시간 (예: 10분)' },
            frequency: { type: 'string', description: '권장 빈도 (예: 주 3회)' },
          },
          required: ['title', 'description'],
        },
        description: '집에서 혼자 연습할 수 있는 연습 플랜 (2-3개)',
      },
    },
    required: ['summary', 'achievements', 'improvement_points', 'practice_plan'],
  },
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const ANTHROPIC_KEY = Deno.env.get('ANTHROPIC_API_KEY')!
  const body = await req.json().catch(() => ({}))
  const { memberName, memberLevel, lessonDate, raw, previousLessons } = body

  if (!raw) {
    return new Response(JSON.stringify({ error: '레슨 메모 데이터가 필요합니다.' }), {
      status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }

  const memoText = typeof raw === 'string' ? raw : (raw.summary ?? JSON.stringify(raw))

  // 이전 레슨 히스토리 섹션
  const historySection = Array.isArray(previousLessons) && previousLessons.length > 0
    ? [
        '',
        '[이전 레슨 기록 (최근 순)]',
        ...previousLessons.map((p: any, i: number) => {
          const date = p.created_at ? new Date(p.created_at).toLocaleDateString('ko-KR') : `${i + 1}회 전`
          const prevNextGoals = Array.isArray(p.next_goals) && p.next_goals.length > 0
            ? p.next_goals.join(', ')
            : (p.next_goals || '')
          return `• ${date}: 요약=${p.summary || '없음'} | 다음목표=${prevNextGoals || '없음'}`
        }),
      ].join('\n')
    : ''

  const prevGoals: string[] = Array.isArray(previousLessons) && previousLessons.length > 0
    ? (() => {
        const latest = previousLessons[0]
        const goals = Array.isArray(latest?.coach_next_goals) && latest.coach_next_goals.length > 0
          ? latest.coach_next_goals
          : (Array.isArray(latest?.next_goals) ? latest.next_goals : [])
        return goals as string[]
      })()
    : []

  const prevGoalsSection = prevGoals.length > 0
    ? `\n[이전 레슨 목표 달성도 평가]\n이전 목표: ${prevGoals.join(', ')}\nlessen_comparison 배열에 각 목표의 이번 레슨 달성 여부를 평가해주세요.`
    : '\n이전 레슨 기록이 없으므로 lesson_comparison은 빈 배열([])로 작성하세요.'

  // 단일 호출로 plan + report 동시 생성
  const combinedPrompt = [
    '당신은 USTA/ITF 자격증을 보유한 전문 테니스 코치 어시스턴트입니다.',
    '',
    '[핵심 규칙]',
    '1. 코치 메모에 등장하는 단어·키워드를 그대로 사용할 것 (임의로 바꾸지 말 것)',
    '2. 메모에 없는 내용은 추가하거나 추론하지 말 것',
    '3. improvement_points·next_goals는 반드시 2개씩, drill_suggestions는 반드시 2개',
    '4. create_lesson_plan 먼저, 그 다음 create_member_report 순서로 두 tool 모두 호출할 것',
    '',
    '[회원 정보]',
    `이름: ${memberName} / 레벨: ${memberLevel ?? '미설정'} / 날짜: ${lessonDate ?? '오늘'}`,
    historySection,
    '',
    '[코치 타이핑 메모]',
    memoText,
    prevGoalsSection,
    '',
    `create_member_report는 위 분석 결과를 ${memberName}님에게 직접 전달하는 친근한 말투로 작성하세요.`,
  ].join('\n')

  const apiRes = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: CLAUDE_HAIKU,
      max_tokens: 2500,
      tools: [PLAN_TOOL, REPORT_TOOL],
      tool_choice: { type: 'any' },
      messages: [{ role: 'user', content: combinedPrompt }],
    }),
  })

  if (!apiRes.ok) {
    const errBody = await apiRes.text()
    console.error('Anthropic API 오류:', apiRes.status, errBody)
    return new Response(JSON.stringify({ error: 'AI API 오류', detail: errBody }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }

  const apiData = await apiRes.json()
  const toolUses = apiData.content?.filter((c: any) => c.type === 'tool_use') ?? []

  const planToolUse = toolUses.find((c: any) => c.name === 'create_lesson_plan')
  const reportToolUse = toolUses.find((c: any) => c.name === 'create_member_report')

  if (!planToolUse?.input) {
    console.error('plan tool_use 응답 없음:', JSON.stringify(apiData))
    return new Response(JSON.stringify({ error: 'AI 응답 없음', detail: apiData.error?.message ?? '' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }

  const planResult = planToolUse.input
  const reportResult = reportToolUse?.input ?? {
    summary: planResult.summary || '',
    achievements: [],
    improvement_points: planResult.improvement_points || [],
    practice_plan: [],
  }

  return new Response(JSON.stringify({ success: true, plan: planResult, report: reportResult }), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  })
})
