-- 每天的翻譯次數（ip:雜湊 或 all）
CREATE TABLE IF NOT EXISTS limits (
  k TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  n INTEGER NOT NULL
);
