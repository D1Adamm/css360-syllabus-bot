-- 005: the questions a new model version is checked with.
--
-- An administrator keeps a short list per course. Before a new version is
-- given to the class, it and the version in class answer the same list, side
-- by side on the course's Model page (app/answer_check.py). NULL means the
-- list was never changed and the starting questions are used.
--
-- Additive and idempotent, like 001-004. No existing row changes value.
ALTER TABLE courses ADD COLUMN IF NOT EXISTS check_questions JSONB;
