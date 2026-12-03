CREATE TABLE IF NOT EXISTS correcciones (
  id TEXT PRIMARY KEY,
  route TEXT NOT NULL,
  target TEXT NOT NULL,
  source TEXT NOT NULL,
  original TEXT NOT NULL,
  spanish TEXT NOT NULL,
  proposal TEXT NOT NULL,
  comment TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applying','applied','discarded')),
  created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS correcciones_estado ON correcciones(status, created);
