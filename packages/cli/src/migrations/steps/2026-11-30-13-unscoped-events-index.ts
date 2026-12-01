import { onlineIndexStep } from "./online-index";

export const unscopedEventsIndex = onlineIndexStep({
	id: "2026-11-30-13-unscoped-events-index",
	table: "events",
	index: "events_unscoped_idx",
	columns: ["id"],
	postgresWhere: '"object_id" is null',
});
