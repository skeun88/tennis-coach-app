/**
 * AI 모델 상수 — 모델 교체 시 여기만 수정할 것
 *
 * 업데이트 절차:
 * 1. 이 파일에서 상수값 변경
 * 2. `npx tsc --noEmit` 에러 0개 확인
 * 3. 영향받는 Edge Function deploy
 *
 * Anthropic deprecation 일정: https://platform.claude.com/docs/en/about-claude/model-deprecations
 * OpenAI deprecation 일정: https://platform.openai.com/docs/deprecations
 */

// ── Anthropic ──────────────────────────────────────────────────────────────
/** 고품질 레슨 분석 (process-lesson 메인 분석). Active until 2027-02-17 */
export const CLAUDE_SONNET = 'claude-sonnet-4-6'

/** 빠른 텍스트 변환·요약·분류 작업. Active until 2026-10-15 이후 not sooner than */
export const CLAUDE_HAIKU = 'claude-haiku-4-5-20251001'

// ── OpenAI ─────────────────────────────────────────────────────────────────
/** 레슨 전사 요약, 경량 JSON 분석 */
export const GPT_4O_MINI = 'gpt-4o-mini'

/** 텍스트 임베딩 (RAG / 검색) */
export const EMBEDDING_MODEL = 'text-embedding-3-small'

/** STT 표준 모드 (OpenAI Whisper) */
export const WHISPER_STANDARD = 'whisper-1'

/** STT 강화 모드 (Groq Whisper Large — 노이즈 환경) */
export const WHISPER_ENHANCED = 'whisper-large-v3-turbo'
