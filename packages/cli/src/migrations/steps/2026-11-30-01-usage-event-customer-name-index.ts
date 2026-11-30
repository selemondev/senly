import { onlineIndexStep } from "./online-index";

export const usageEventCustomerNameIndex = onlineIndexStep({
	id: "2026-11-30-01-usage-event-customer-name-index",
	table: "usage_events",
	index: "usage_events_customer_id_name_timestamp_idx",
	columns: ["customer_id", "name", "timestamp"],
});
