-- 학부모 초대코드 테이블
-- 초대코드는 본사(관리자)가 Supabase Dashboard에서 직접 발급
-- 학부모 계정은 회원(members) 계정과 완전히 독립
CREATE TABLE parent_invite_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  is_used boolean NOT NULL DEFAULT false,
  attempt_count int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5,
  used_by uuid REFERENCES auth.users(id),
  used_at timestamptz,
  expires_at timestamptz NOT NULL,  -- 필수 유효기간
  notes text,                       -- 관리자 메모 (발급 대상 학생 등)
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 학부모 프로필 (초대코드 활성화 후 생성)
-- member_id는 다음 단계에서 학생 연결 시 설정
CREATE TABLE parent_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  invite_code_id uuid REFERENCES parent_invite_codes(id),
  member_id uuid REFERENCES public.members(id),  -- 연결된 학생 (다음 단계)
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- RLS
-- 참고: code_attempt_logs 테이블은 companion_tables.sql에서 생성
-- parent 타입 시도도 동일 테이블에 기록됨
ALTER TABLE parent_invite_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE parent_profiles ENABLE ROW LEVEL SECURITY;

-- 초대코드: service_role만 접근, 강사/회원 차단
CREATE POLICY "service_all_parent_invite_codes"
  ON parent_invite_codes FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- 학부모 프로필: 본인만 READ (앱 is_active 체크용)
CREATE POLICY "parent_read_own_profile"
  ON parent_profiles FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "service_insert_parent_profiles"
  ON parent_profiles FOR INSERT TO service_role
  WITH CHECK (true);

CREATE POLICY "service_update_parent_profiles"
  ON parent_profiles FOR UPDATE TO service_role
  USING (true);

-- 인덱스
CREATE INDEX idx_parent_invite_codes_code ON parent_invite_codes(code);
CREATE INDEX idx_parent_profiles_user_id ON parent_profiles(user_id);

-- 코드 유효성 사전 확인 (인증 불필요, 사용자 생성 전 호출)
-- 읽기 전용 — attempt_count 변경 없음
CREATE OR REPLACE FUNCTION validate_parent_invite_code(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invite parent_invite_codes%ROWTYPE;
BEGIN
  SELECT * INTO v_invite FROM parent_invite_codes WHERE code = p_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'invalid_code');
  END IF;
  IF v_invite.attempt_count >= v_invite.max_attempts THEN
    RETURN jsonb_build_object('error', 'limit_exceeded');
  END IF;
  IF v_invite.is_used THEN
    RETURN jsonb_build_object('error', 'code_used');
  END IF;
  IF v_invite.expires_at <= NOW() THEN
    RETURN jsonb_build_object('error', 'code_expired');
  END IF;
  RETURN jsonb_build_object('valid', true);
END;
$$;

-- 원자적 활성화 함수 (FOR UPDATE 잠금 → 동시성 안전)
-- validate_parent_invite_code 통과 후 호출
CREATE OR REPLACE FUNCTION activate_parent(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invite parent_invite_codes%ROWTYPE;
BEGIN
  -- 행 잠금
  SELECT * INTO v_invite FROM parent_invite_codes WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'invalid_code');
  END IF;

  IF v_invite.attempt_count >= v_invite.max_attempts THEN
    RETURN jsonb_build_object('error', 'limit_exceeded');
  END IF;

  IF v_invite.is_used THEN
    UPDATE parent_invite_codes SET attempt_count = attempt_count + 1 WHERE id = v_invite.id;
    RETURN jsonb_build_object('error', 'code_used');
  END IF;

  IF v_invite.expires_at <= NOW() THEN
    UPDATE parent_invite_codes SET attempt_count = attempt_count + 1 WHERE id = v_invite.id;
    RETURN jsonb_build_object('error', 'code_expired');
  END IF;

  -- 원자적 활성화
  INSERT INTO parent_profiles (user_id, invite_code_id, is_active)
  VALUES (p_user_id, v_invite.id, true)
  ON CONFLICT (user_id) DO UPDATE
    SET is_active = true, invite_code_id = v_invite.id;

  UPDATE parent_invite_codes
  SET is_used = true, used_by = p_user_id, used_at = NOW()
  WHERE id = v_invite.id;

  RETURN jsonb_build_object('success', true);
END;
$$;
