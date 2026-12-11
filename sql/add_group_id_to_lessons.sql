ALTER TABLE public.lessons ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES public.kids_classes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_lessons_group_id ON public.lessons(group_id);
