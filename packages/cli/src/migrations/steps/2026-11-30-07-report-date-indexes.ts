import type { MigrationStep } from "../step";
import { onlineIndexStep } from "./online-index";

const ID = "2026-11-30-07-report-date-indexes";

const INDEXES = [
	onlineIndexStep({
		id: ID,
		table: "invoices",
		index: "invoices_finalized_at_idx",
		columns: ["finalized_at"],
	}),
	onlineIndexStep({
		id: ID,
		table: "invoices",
		index: "invoices_voided_at_idx",
		columns: ["voided_at"],
	}),
	onlineIndexStep({
		id: ID,
		table: "invoices",
		index: "invoices_marked_uncollectible_at_idx",
		columns: ["marked_uncollectible_at"],
	}),
	onlineIndexStep({
		id: ID,
		table: "credit_notes",
		index: "credit_notes_created_at_idx",
		columns: ["created_at"],
	}),
	onlineIndexStep({
		id: ID,
		table: "credit_notes",
		index: "credit_notes_voided_at_idx",
		columns: ["voided_at"],
	}),
	onlineIndexStep({
		id: ID,
		table: "ledger_entries",
		index: "ledger_entries_currency_created_idx",
		columns: ["currency", "created_at"],
	}),
];

export const reportDateIndexes: MigrationStep = {
	id: ID,
	position: "before_diff",
	tables: ["invoices", "credit_notes", "ledger_entries"],
	statements: (dialect, window) =>
		INDEXES.flatMap((index) => index.statements(dialect, window)),
	isApplied: async (query, dialect) => {
		for (const index of INDEXES) {
			if (!(await index.isApplied(query, dialect))) return false;
		}
		return true;
	},
};
