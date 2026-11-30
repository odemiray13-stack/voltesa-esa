CREATE TABLE channels (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
INSERT INTO channels (id, name, name_key) VALUES (1, 'Trendyol', 'trendyol');

CREATE TABLE daily (
  channel_id INTEGER NOT NULL REFERENCES channels(id),
  day TEXT NOT NULL,
  uploaded INTEGER NOT NULL CHECK(uploaded >= 0),
  uploading INTEGER NOT NULL CHECK(uploading >= 0),
  sales INTEGER NOT NULL CHECK(sales >= 0),
  revenue INTEGER NOT NULL CHECK(revenue >= 0),
  target INTEGER NOT NULL CHECK(target >= 0),
  PRIMARY KEY (channel_id, day)
);
CREATE INDEX daily_day ON daily(day);
CREATE TABLE updates (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX updates_day ON updates(day DESC, id DESC);
CREATE TABLE campaigns (
  id INTEGER PRIMARY KEY,
  channel_id INTEGER NOT NULL REFERENCES channels(id),
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('İndirim','Kupon','Ücretsiz kargo','Diğer')),
  description TEXT NOT NULL,
  starts TEXT NOT NULL,
  ends TEXT NOT NULL CHECK(ends >= starts),
  request_id TEXT NOT NULL UNIQUE,
  notification TEXT,
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0, 1)),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1))
);
CREATE INDEX campaigns_visibility ON campaigns(deleted, archived, ends DESC, id DESC);
CREATE TABLE people (
  medium TEXT NOT NULL CHECK(medium IN ('web', 'telegram')),
  identity TEXT NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'denied')),
  requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(medium, identity)
);
CREATE INDEX people_approval ON people(medium, status);
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
  recipient TEXT NOT NULL,
  message TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued', 'sent', 'failed', 'cancelled')),
  UNIQUE (campaign_id, recipient)
);
CREATE INDEX outbox_queue ON outbox(state, next_at, id);

CREATE TRIGGER campaign_notification AFTER INSERT ON campaigns
WHEN NEW.notification IS NOT NULL
BEGIN
  INSERT INTO outbox(campaign_id, recipient, message)
  SELECT NEW.id, identity, NEW.notification FROM people
  WHERE medium = 'telegram' AND status = 'approved';
END;
