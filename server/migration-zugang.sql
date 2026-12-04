-- Bestehende Tabellen: Wahlvorsteher, E-Mail und Zugang per Link und Ende der Auszaehlung je Wahllokal.
ALTER TABLE wahllokal ADD COLUMN IF NOT EXISTS vorsteher VARCHAR(160) NULL,
  ADD COLUMN IF NOT EXISTS email VARCHAR(254) NULL,
  ADD COLUMN IF NOT EXISTS zugang_hash CHAR(64) NULL UNIQUE,
  ADD COLUMN IF NOT EXISTS zugang_gesendet DATETIME NULL,
  ADD COLUMN IF NOT EXISTS beendet DATETIME NULL;
