-- Ratings of AI results. No photo, file name, IP, user agent or exact time is stored.
CREATE TABLE IF NOT EXISTS ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,                                        -- YYYY-MM-DD (UTC)
  model_version TEXT NOT NULL,                              -- v1, v2, ...
  rating TEXT NOT NULL CHECK (rating IN ('up', 'down')),
  backend TEXT NOT NULL CHECK (backend IN ('webgpu', 'wasm')),
  device TEXT NOT NULL CHECK (device IN ('mobile', 'desktop')),
  mode TEXT NOT NULL CHECK (mode IN ('finer', 'denoise-light', 'denoise-strong', 'upscale')),
  scale INTEGER NOT NULL CHECK (scale IN (1, 2, 4))
);

CREATE INDEX IF NOT EXISTS ratings_by_version ON ratings (model_version, mode, backend, device);
