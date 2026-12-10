-- 동승자 초대코드 테이블
-- 초대코드는 본사(관리자)가 Supabase Dashboard에서 직접 발급
CREATE TABLE companion_invite_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  is_used boolean NOT NULL DEFAULT false,
  attempt_count int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5,
  used_by uuid REFERENCES auth.users(id),
  used_at timestamptz,
  expires_at timestamptz,       -- NULL = 만료 없음
  notes text,                   -- 관리자 메모 (발급 대상 등)
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 동승자 프로필 (초대코드 활성화 후 생성)
CREATE TABLE companion_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  invite_code_id uuid REFERENCES companion_invite_codes(id),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id)
);

-- RLS
ALTER TABLE companion_invite_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_profiles ENABLE ROW LEVEL SECURITY;

-- companion_invite_codes: service_role(Edge Function)만 접근
CREATE POLICY "service_all_invite_codes"
  ON companion_invite_codes FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- companion_profiles: 본인 프로필 조회 (앱 로그인 체크용)
CREATE POLICY "companion_read_own_profile"
  ON companion_profiles FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- service_role만 삽입/수정 (Edge Function에서)
CREATE POLICY "service_insert_companion_profiles"
  ON companion_profiles FOR INSERT TO service_role
  WITH CHECK (true);

CREATE POLICY "service_update_companion_profiles"
  ON companion_profiles FOR UPDATE TO service_role
  USING (true);

-- 인덱스
CREATE INDEX idx_companion_invite_codes_code ON companion_invite_codes(code);
CREATE INDEX idx_companion_profiles_user_id ON companion_profiles(user_id);
