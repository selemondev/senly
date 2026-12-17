import type { MigrationStep } from "../step";
import { onlineIndexStep } from "./online-index";

const ID = "2026-11-30-08-discount-trial-indexes";

const INDEXES = [
	onlineIndexStep({
		id: ID,
		table: "subscriptions",
		index: "subscriptions_discount_status_idx",
		columns: ["discount_id", "status"],
	}),
	onlineIndexStep({
		id: ID,
		table: "discount_redemptions",
		index: "discount_redemptions_subscription_idx",
		columns: ["subscription_id"],
	}),
];

export const discountTrialIndexes: MigrationStep = {
	id: ID,
	position: "before_diff",
	tables: ["subscriptions", "discount_redemptions"],
	statements: (dialect, window) =>
		INDEXES.flatMap((index) => index.statements(dialect, window)),
	isApplied: async (query, dialect) => {
		for (const index of INDEXES) {
			if (!(await index.isApplied(query, dialect))) return false;
		}
		return true;
	},
};
