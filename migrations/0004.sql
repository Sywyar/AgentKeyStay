-- A repository can have several handoffs, each with its own name and versions.
CREATE TABLE named_handoffs (
  repository_id INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT 'main',
  version INTEGER NOT NULL,
  repository TEXT NOT NULL,
  client TEXT NOT NULL,
  saved_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  size INTEGER NOT NULL,
  iv TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (repository_id, name, version)
) STRICT;
INSERT INTO named_handoffs (repository_id, version, repository, client, saved_at, used_at, size, iv, body)
  SELECT repository_id, version, repository, client, saved_at, used_at, size, iv, body FROM handoffs;
DROP TABLE handoffs;
ALTER TABLE named_handoffs RENAME TO handoffs;
