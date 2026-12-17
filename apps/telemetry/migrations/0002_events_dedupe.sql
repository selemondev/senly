DELETE FROM events
WHERE id NOT IN (
	SELECT MIN(id) FROM events GROUP BY session_id, event, client_timestamp
);

CREATE UNIQUE INDEX events_session_event_timestamp ON events (session_id, event, client_timestamp);
