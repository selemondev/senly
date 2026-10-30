-- Retention: the Worker's daily cron deletes rows whose received_at is older than 400 days.
CREATE TABLE events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	received_at TEXT NOT NULL,
	client_timestamp TEXT NOT NULL,
	event TEXT NOT NULL,
	schema_version INTEGER NOT NULL,
	anonymous_id TEXT NOT NULL,
	project_id TEXT,
	session_id TEXT NOT NULL,
	package_name TEXT NOT NULL,
	senly_version TEXT NOT NULL,
	os TEXT NOT NULL,
	arch TEXT NOT NULL,
	runtime TEXT NOT NULL,
	runtime_version TEXT NOT NULL,
	ci INTEGER NOT NULL,
	node_env TEXT NOT NULL,
	properties TEXT NOT NULL
);

CREATE INDEX events_received_at ON events (received_at);
CREATE INDEX events_event_received_at ON events (event, received_at);
