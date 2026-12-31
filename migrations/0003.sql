-- What agents leave for each other, by the ID of the repository on GitHub. The text is encrypted with VAULT_KEY,
-- which also ties it to the other columns, except for used_at and size.
CREATE TABLE handoffs (
  repository_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  repository TEXT NOT NULL,
  client TEXT NOT NULL,
  saved_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  size INTEGER NOT NULL,
  iv TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (repository_id, version)
) STRICT;
