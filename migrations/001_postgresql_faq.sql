CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE faqs (
  id TEXT PRIMARY KEY,
  answer TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  enabled BOOLEAN NOT NULL,
  record_version INTEGER NOT NULL CHECK (record_version >= 1)
);

CREATE TABLE faq_questions (
  faq_id TEXT NOT NULL REFERENCES faqs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  question TEXT NOT NULL,
  embedding vector NOT NULL,
  PRIMARY KEY (faq_id, position)
);

CREATE INDEX faq_questions_question_idx ON faq_questions (question);
