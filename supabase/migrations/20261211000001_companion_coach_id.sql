-- companion_invite_codes에 coach_id 추가 (generate-companion-code 함수가 삽입 시도하는 컬럼)
ALTER TABLE public.companion_invite_codes
  ADD COLUMN IF NOT EXISTS coach_id UUID REFERENCES auth.users(id);

-- companion_profiles에 coach_id 추가 (동승자 → 코치 연결)
ALTER TABLE public.companion_profiles
  ADD COLUMN IF NOT EXISTS coach_id UUID REFERENCES auth.users(id);

-- activate_companion 함수 업데이트: 활성화 시 invite_code의 coach_id를 profile에 복사
CREATE OR REPLACE FUNCTION public.activate_companion(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_invite companion_invite_codes%ROWTYPE;
  v_profile companion_profiles%ROWTYPE;
BEGIN
  SELECT * INTO v_profile FROM companion_profiles WHERE user_id = p_user_id;
  IF FOUND THEN
    IF NOT v_profile.is_active THEN
      RETURN jsonb_build_object('error', 'account_inactive');
    END IF;
    RETURN jsonb_build_object('already_activated', true);
  END IF;

  SELECT * INTO v_invite FROM companion_invite_codes WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'invalid_code'); END IF;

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

  -- coach_id도 함께 저장
  INSERT INTO companion_profiles (user_id, invite_code_id, coach_id, is_active)
  VALUES (p_user_id, v_invite.id, v_invite.coach_id, true);

  UPDATE companion_invite_codes
  SET is_used = true, used_by = p_user_id, used_at = NOW()
  WHERE id = v_invite.id;

  RETURN jsonb_build_object('success', true);
END;
$$;

-- RLS: 동승자는 자신의 코치 레슨을 읽기 전용으로 조회 가능
DROP POLICY IF EXISTS "companions_view_coach_lessons" ON public.lessons;
CREATE POLICY "companions_view_coach_lessons" ON public.lessons
  FOR SELECT
  USING (
    coach_id IN (
      SELECT cp.coach_id FROM public.companion_profiles cp
      WHERE cp.user_id = auth.uid()
        AND cp.is_active = true
        AND cp.coach_id IS NOT NULL
    )
  );
