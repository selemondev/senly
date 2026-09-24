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
	// database will accept, so adding `immutable()` must not compare as a no-op.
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
