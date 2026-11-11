-- Stream viewers tracking table
-- Tracks active viewers via heartbeat pings (every 15s)
CREATE TABLE IF NOT EXISTS stream_viewers (
  stream_id UUID NOT NULL REFERENCES streams_evento(id) ON DELETE CASCADE,
  viewer_id VARCHAR(255) NOT NULL,
  last_ping TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (stream_id, viewer_id)
);

CREATE INDEX IF NOT EXISTS idx_stream_viewers_ping ON stream_viewers (stream_id, last_ping);
