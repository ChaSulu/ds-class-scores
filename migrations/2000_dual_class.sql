CREATE TABLE dual_sessions (
  digest TEXT PRIMARY KEY, room TEXT NOT NULL, uid TEXT NOT NULL, number TEXT NOT NULL, expires INTEGER NOT NULL, managed_ok INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX dual_sessions_owner ON dual_sessions(room,uid);
CREATE TABLE dual_room_tokens (room TEXT PRIMARY KEY, token TEXT NOT NULL);
CREATE TABLE dual_managed_sessions (digest TEXT PRIMARY KEY, parent TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE dual_teachers (digest TEXT PRIMARY KEY, room TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE dual_nicknames (room TEXT NOT NULL, uid TEXT NOT NULL, name TEXT NOT NULL, number TEXT, PRIMARY KEY(room,uid));
CREATE TABLE dual_config (
  room TEXT NOT NULL, course TEXT NOT NULL, loginTitle TEXT NOT NULL, loginText TEXT NOT NULL, loginButton TEXT NOT NULL, PRIMARY KEY(room,course)
);
CREATE TABLE dual_notices (
  id INTEGER PRIMARY KEY, room TEXT NOT NULL, course TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, published INTEGER NOT NULL, updated INTEGER NOT NULL
);
CREATE INDEX dual_notices_room ON dual_notices(room,course,published,updated);
CREATE TABLE dual_scores (
  room TEXT NOT NULL, course TEXT NOT NULL, uid TEXT NOT NULL, source TEXT NOT NULL, id TEXT NOT NULL,
  paper TEXT NOT NULL, mode TEXT NOT NULL, label TEXT NOT NULL, started INTEGER NOT NULL, revision INTEGER NOT NULL,
  answered INTEGER NOT NULL, total INTEGER NOT NULL, submitted INTEGER NOT NULL, score REAL NOT NULL, maxScore REAL NOT NULL,
  pending INTEGER NOT NULL, updated INTEGER NOT NULL, detail TEXT NOT NULL, PRIMARY KEY(room,course,uid,source,id)
);
CREATE INDEX dual_score_board ON dual_scores(room,course,source,paper,mode,submitted,score);
CREATE TABLE dual_visits (
  room TEXT NOT NULL, course TEXT NOT NULL, visitor TEXT NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL,
  hits INTEGER NOT NULL, uid TEXT, PRIMARY KEY(room,course,visitor)
);
