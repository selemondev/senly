import { sameSnapshotValue } from "../../internal/snapshot.js";
import type { ColumnIR, TableIR } from "../ir.js";

export const sameColumn = (left: ColumnIR, right: ColumnIR): boolean =>
	sameSnapshotValue(left, right);

const stripExtraMetadata = <
	TExtra extends {
		propertyName?: string | undefined;
		referenceResolver?: unknown | undefined;
	},
>(
	extra: TExtra,
) => {
	const {
		propertyName: _propertyName,
		referenceResolver: _referenceResolver,
		...rest
	} = extra;
	return rest;
};

const comparableTable = (table: TableIR) => ({
	name: table.name,
	columns: table.columns,
	indexes: table.indexes.map(stripExtraMetadata),
	uniques: table.uniques.map(stripExtraMetadata),
	foreignKeys: table.foreignKeys.map(stripExtraMetadata),
	checks: table.checks.map(stripExtraMetadata),
	// The mutation guard is part of a table's identity: it decides which DML the
	// database will accept. Omitting it made append-only status invisible to
	// every equivalence check, so a release whose only change was adding
	// `immutable()` compiled byte-identical to its parent and tripped
	// `version_noop_table_change` — the next release anyone would want to write
	// (hardening `ledger_entries`) was un-authorable.
	mutationGuard: table.mutationGuard,
});

export const sameTable = (left: TableIR, right: TableIR): boolean => {
	if (!sameSnapshotValue(comparableTable(left), comparableTable(right))) {
		return false;
	}
	return left.foreignKeys.every(
		(foreignKey, index) =>
			foreignKey.referenceResolver ===
			right.foreignKeys[index]?.referenceResolver,
	);
};
