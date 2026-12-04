-- coach_reviews에 동일한 (coach_id, member_id) UNIQUE constraint 2개 존재
-- coach_reviews_coach_id_member_id_key (자동 명명) + coach_reviews_coach_member_unique (명시적)
-- 자동 명명된 중복 제거, 명시적 이름 유지

ALTER TABLE public.coach_reviews
  DROP CONSTRAINT IF EXISTS coach_reviews_coach_id_member_id_key;
