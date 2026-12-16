-- kids_class_members 테이블에 lesson_package_id 컬럼 추가
ALTER TABLE kids_class_members
  ADD COLUMN IF NOT EXISTS lesson_package_id uuid REFERENCES lesson_packages(id) ON DELETE SET NULL;
