-- 동승자 초대코드 테이블
-- 초대코드는 본사(관리자)가 Supabase Dashboard에서 직접 발급
-- coach_id 종속 없음 — 강사와 독립 계정 관리
CREATE TABLE companion_invite_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  is_used boolean NOT NULL DEFAULT false,
  attempt_count int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5,
  used_by uuid REFERENCES auth.users(id),
  used_at timestamptz,
  expires_at timestamptz NOT NULL,  -- 필수 유효기간
  notes text,                       -- 관리자 메모 (발급 대상 등)
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 동승자 프로필 (초대코드 활성화 후 생성)
-- coach_id 없음 — 강사와 독립
CREATE TABLE companion_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  invite_code_id uuid REFERENCES companion_invite_codes(id),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 코드 입력 시도 로그 (사용자별 brute-force 방지)
-- 존재하지 않는 코드 입력 포함 추적
-- user_id: 인증 사용자(동승자), ip_address: 미인증 사용자(학부모)
CREATE TABLE code_attempt_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_type text NOT NULL CHECK (code_type IN ('companion', 'parent')),
  user_id uuid REFERENCES auth.users(id),
  ip_address text,
  attempted_code text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- RLS
ALTER TABLE companion_invite_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE code_attempt_logs ENABLE ROW LEVEL SECURITY;

-- 초대코드: service_role(Edge Function)만 접근, 일반 강사 차단
CREATE POLICY "service_all_invite_codes"
  ON companion_invite_codes FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- 동승자 프로필: 본인만 READ (앱 is_active 체크용)
CREATE POLICY "companion_read_own_profile"
  ON companion_profiles FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "service_insert_companion_profiles"
  ON companion_profiles FOR INSERT TO service_role
  WITH CHECK (true);

CREATE POLICY "service_update_companion_profiles"
  ON companion_profiles FOR UPDATE TO service_role
  USING (true);

-- 시도 로그: service_role만 접근
CREATE POLICY "service_all_code_attempt_logs"
  ON code_attempt_logs FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- 인덱스
CREATE INDEX idx_companion_invite_codes_code ON companion_invite_codes(code);
CREATE INDEX idx_companion_profiles_user_id ON companion_profiles(user_id);
CREATE INDEX idx_code_attempt_logs_user ON code_attempt_logs(user_id, code_type, created_at)
  WHERE user_id IS NOT NULL;
CREATE INDEX idx_code_attempt_logs_ip ON code_attempt_logs(ip_address, code_type, created_at)
  WHERE ip_address IS NOT NULL;

-- 시도 횟수 확인 + 로그 기록 (원자적)
-- 존재하지 않는 코드 포함, 모든 입력 시도 추적
CREATE OR REPLACE FUNCTION check_and_log_attempt(
  p_code_type text,
  p_user_id uuid,       -- 인증 사용자: user_id 기준 제한
  p_ip_address text,    -- 미인증 사용자: IP 기준 제한
  p_attempted_code text,
  p_max_per_hour int DEFAULT 10
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count int := 0;
  v_window timestamptz := NOW() - INTERVAL '1 hour';
BEGIN
  IF p_user_id IS NOT NULL THEN
    SELECT COUNT(*) INTO v_count FROM code_attempt_logs
    WHERE user_id = p_user_id AND code_type = p_code_type AND created_at >= v_window;
  ELSIF p_ip_address IS NOT NULL THEN
    SELECT COUNT(*) INTO v_count FROM code_attempt_logs
    WHERE ip_address = p_ip_address AND code_type = p_code_type AND created_at >= v_window;
  END IF;

  IF v_count >= p_max_per_hour THEN
    RETURN jsonb_build_object('error', 'too_many_attempts');
  END IF;

  -- 모든 시도 기록 (성공 여부와 무관)
  INSERT INTO code_attempt_logs (code_type, user_id, ip_address, attempted_code)
  VALUES (p_code_type, p_user_id, p_ip_address, p_attempted_code);

  RETURN jsonb_build_object('allowed', true);
END;
$$;

-- 원자적 활성화 함수 (FOR UPDATE 잠금 → 동시성 안전)
-- Edge Function에서 호출, SECURITY DEFINER로 RLS 우회
CREATE OR REPLACE FUNCTION activate_companion(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invite companion_invite_codes%ROWTYPE;
  v_profile companion_profiles%ROWTYPE;
BEGIN
  -- 이미 활성화 여부 확인 (재활성화 차단 포함)
  SELECT * INTO v_profile FROM companion_profiles WHERE user_id = p_user_id;
  IF FOUND THEN
    IF NOT v_profile.is_active THEN
      -- 비활성 계정: 어떤 코드로도 재활성화 불가
      RETURN jsonb_build_object('error', 'account_inactive');
    END IF;
    RETURN jsonb_build_object('already_activated', true);
  END IF;

  -- 행 잠금 (동시 요청 직렬화)
  SELECT * INTO v_invite FROM companion_invite_codes WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'invalid_code');
  END IF;

  IF v_invite.attempt_count >= v_invite.max_attempts THEN
    RETURN jsonb_build_object('error', 'limit_exceeded');
  END IF;

  IF v_invite.is_used THEN
    UPDATE companion_invite_codes SET attempt_count = attempt_count + 1 WHERE id = v_invite.id;
    RETURN jsonb_build_object('error', 'code_used');
  END IF;

  IF v_invite.expires_at <= NOW() THEN
    UPDATE companion_invite_codes SET attempt_count = attempt_count + 1 WHERE id = v_invite.id;
    RETURN jsonb_build_object('error', 'code_expired');
  END IF;

  -- 원자적 활성화
  INSERT INTO companion_profiles (user_id, invite_code_id, is_active)
  VALUES (p_user_id, v_invite.id, true);

  UPDATE companion_invite_codes
  SET is_used = true, used_by = p_user_id, used_at = NOW()
  WHERE id = v_invite.id;

  RETURN jsonb_build_object('success', true);
END;
$$;
