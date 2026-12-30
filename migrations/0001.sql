-- Everything that affects a decision. The Worker trusts a row only when its mac is right.
CREATE TABLE records (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  lookup TEXT,
  expires_at INTEGER,
  body TEXT NOT NULL,
  mac TEXT NOT NULL,
  PRIMARY KEY (kind, id)
) STRICT;
CREATE UNIQUE INDEX records_lookup ON records (kind, lookup) WHERE lookup IS NOT NULL;
CREATE INDEX records_expiry ON records (expires_at);

-- The log. For display only, never used for a decision.
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL
) STRICT;
CREATE INDEX events_at ON events (at);
