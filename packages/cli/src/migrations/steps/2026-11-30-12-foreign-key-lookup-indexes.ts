import type { MigrationStep } from "../step";
import { onlineIndexStep } from "./online-index";

const ID = "2026-11-30-12-foreign-key-lookup-indexes";

const INDEXES = [
	onlineIndexStep({
		id: ID,
		table: "benefit_grants",
		index: "benefit_grants_payment_intent_idx",
		columns: ["payment_intent_id"],
	}),
	onlineIndexStep({
		id: ID,
		table: "provider_callbacks",
		index: "provider_callbacks_payment_receipt_idx",
		columns: ["payment_receipt_id"],
	}),
	onlineIndexStep({
		id: ID,
		table: "provider_callbacks",
		index: "provider_callbacks_refund_idx",
		columns: ["refund_id"],
	}),
	onlineIndexStep({
		id: ID,
		table: "provider_callbacks",
		index: "provider_callbacks_event_record_idx",
		columns: ["provider_event_record_id"],
	}),
	onlineIndexStep({
		id: ID,
		table: "provider_event_records",
		index: "provider_event_records_checkout_session_idx",
		columns: ["checkout_session_id"],
	}),
	onlineIndexStep({
		id: ID,
		table: "subscription_items",
		index: "subscription_item_meter_idx",
		columns: ["meter_id"],
	}),
	onlineIndexStep({
		id: ID,
		table: "subscriptions",
		index: "subscriptions_payment_method_idx",
		columns: ["payment_method_id"],
	}),
];

export const foreignKeyLookupIndexes: MigrationStep = {
	id: ID,
	position: "before_diff",
	tables: [
		"benefit_grants",
		"provider_callbacks",
		"provider_event_records",
		"subscription_items",
		"subscriptions",
	],
	statements: (dialect, window) =>
		INDEXES.flatMap((index) => index.statements(dialect, window)),
	isApplied: async (query, dialect) => {
		for (const index of INDEXES) {
			if (!(await index.isApplied(query, dialect))) return false;
		}
		return true;
	},
};
