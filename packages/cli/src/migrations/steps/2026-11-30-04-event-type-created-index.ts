import { onlineIndexStep } from "./online-index";

export const eventTypeCreatedIndex = onlineIndexStep({
	id: "2026-11-30-04-event-type-created-index",
	table: "events",
	index: "events_type_created_idx",
	columns: ["type", "created_at", "id"],
});
