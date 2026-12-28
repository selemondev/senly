import { randomUUID } from "node:crypto";

import type { ColumnIR, ExpressionIR, TableIR } from "@senly/schema/engine";
import {
	generateSQL,
	generateTriggers,
	planMysqlTable,
} from "@senly/schema/engine";
import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { compileSenlySchemaAtVersion } from "@/core/schema-registry";
import { refusalOf } from "@/test-support/migrated-database";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason,
	isTestedMysqlImage,
} from "@/test-support/mysql-harness";

const MYSQL_ENGINES = ["mysql:8.0", "mysql:8.4", "mysql:9.7"].filter(
	isTestedMysqlImage,
);
const INNODB_MAX_KEY_BYTES = 3072;
const UTF8MB4_BYTES_PER_CHAR = 4;
const FOUR_BYTE_GLYPHS = ["😀", "😁", "😂", "😃", "😄", "😅", "😆", "😉"];

const schema = compileSenlySchemaAtVersion(SENLY_TABLES_VERSION);

interface KeyTarget {
	readonly table: TableIR;
	readonly name: string;
	readonly kind: "primary_key" | "inline_unique" | "unique";
	readonly columns: readonly ColumnIR[];
	readonly where?: ExpressionIR | undefined;
}

const columnKeyBytes = (column: ColumnIR): number => {
	const nullByte = column.nullable ? 1 : 0;
	switch (column.type) {
		case "string":
			return (column.length ?? 191) * UTF8MB4_BYTES_PER_CHAR + 2 + nullByte;
		case "uuid":
			return 36 + 2 + nullByte;
		case "enum":
			return ((column.enumValues?.length ?? 0) <= 255 ? 1 : 2) + nullByte;
		case "bigint":
		case "id":
		case "timestamp":
		case "timestamptz":
			return 8 + nullByte;
		case "integer":
			return 4 + nullByte;
		case "date":
			return 3 + nullByte;
		case "boolean":
			return 1 + nullByte;
		case "decimal":
			return 30 + nullByte;
		case "text":
		case "json":
			return Number.POSITIVE_INFINITY;
	}
};

const isRedundantNotNull = (
	expression: ExpressionIR,
	keyColumns: ReadonlySet<string>,
): boolean =>
	expression.kind === "is_not_null" &&
	expression.expression.kind === "column" &&
	keyColumns.has(expression.expression.name);

const hasMysqlMarker = (
	where: ExpressionIR | undefined,
	keyColumns: ReadonlySet<string>,
): boolean => {
	if (!where) return false;
	if (isRedundantNotNull(where, keyColumns)) return false;
	if (where.kind === "logical" && where.operator === "and") {
		return where.expressions.some(
			(term) => !isRedundantNotNull(term, keyColumns),
		);
	}
	return true;
};

const collectKeyTargets = (): KeyTarget[] => {
	const targets: KeyTarget[] = [];
	for (const table of schema.tables) {
		const columns = Object.values(table.columns);
		const byName = new Map(columns.map((column) => [column.name, column]));
		const pkColumns = columns.filter((column) => column.primaryKey);
		if (pkColumns.length > 0) {
			targets.push({
				table,
				name: "PRIMARY",
				kind: "primary_key",
				columns: pkColumns,
			});
		}
		for (const column of columns) {
			if (!column.unique) continue;
			targets.push({
				table,
				name: `${table.name}.${column.name}`,
				kind: "inline_unique",
				columns: [column],
			});
		}
		for (const unique of table.uniques) {
			const resolved: ColumnIR[] = [];
			for (const ref of unique.columns) {
				const found = byName.get(ref.name);
				if (found) resolved.push(found);
			}
			targets.push({
				table,
				name: unique.name,
				kind: "unique",
				columns: resolved,
				where: unique.where,
			});
		}
	}
	return targets;
};

const ALL_KEYS = collectKeyTargets();

const currencyRegexColumns = (table: TableIR): Set<string> => {
	const matched = new Set<string>();
	const visit = (expr: ExpressionIR) => {
		if (expr.kind === "matches" && expr.expression.kind === "column") {
			if (expr.pattern === "^[A-Z]{3}$") matched.add(expr.expression.name);
			return;
		}
		if (expr.kind === "logical") {
			for (const child of expr.expressions) visit(child);
		}
		if (expr.kind === "not") visit(expr.expression);
	};
	for (const check of table.checks) visit(check.expression);
	return matched;
};

const urlLikeColumns = (table: TableIR): Set<string> => {
	const matched = new Set<string>();
	const visit = (expr: ExpressionIR) => {
		if (
			expr.kind === "like" &&
			expr.expression.kind === "column" &&
			expr.pattern === "https://%"
		) {
			matched.add(expr.expression.name);
			return;
		}
		if (expr.kind === "logical") {
			for (const child of expr.expressions) visit(child);
		}
	};
	for (const check of table.checks) visit(check.expression);
	return matched;
};

const asciiCode3 = (seed: number): string => {
	const a = 65 + (Math.floor(seed / 676) % 26);
	const b = 65 + (Math.floor(seed / 26) % 26);
	const c = 65 + (seed % 26);
	return String.fromCharCode(a, b, c);
};

const fullLengthFourByte = (
	length: number,
	seed: number,
	tailGlyphIndex: number,
): string => {
	const tail = FOUR_BYTE_GLYPHS[tailGlyphIndex % FOUR_BYTE_GLYPHS.length]!;
	if (length <= 1) return tail;
	const prefixGlyph = FOUR_BYTE_GLYPHS[(seed >> 3) % FOUR_BYTE_GLYPHS.length]!;
	const midGlyph = FOUR_BYTE_GLYPHS[(seed + 1) % FOUR_BYTE_GLYPHS.length]!;
	if (length === 2) return `${midGlyph}${tail}`;
	return `${prefixGlyph}${midGlyph.repeat(length - 2)}${tail}`;
};

const fullLengthStringFor = (
	table: TableIR,
	column: ColumnIR,
	seed: number,
	tailOffset = 0,
) => {
	const length = column.length ?? 191;
	if (currencyRegexColumns(table).has(column.name)) {
		const value = asciiCode3(seed + tailOffset);
		return { value, expectedChars: 3, expectedBytes: 3 };
	}
	if (urlLikeColumns(table).has(column.name)) {
		const prefix = "https://";
		const fill = fullLengthFourByte(length - prefix.length, seed, tailOffset);
		const value = `${prefix}${fill}`;
		return {
			value,
			expectedChars: length,
			expectedBytes: prefix.length + (length - prefix.length) * 4,
		};
	}
	const value = fullLengthFourByte(length, seed, tailOffset);
	return { value, expectedChars: length, expectedBytes: length * 4 };
};

type RowValue = string | number | bigint | boolean | Date | null;
type RowMap = Record<string, RowValue>;

const baseValueForColumn = (
	table: TableIR,
	column: ColumnIR,
	seed: number,
): RowValue => {
	const start = new Date("2026-11-20T00:00:00.000Z");
	const end = new Date("2026-12-20T00:00:00.000Z");
	switch (column.type) {
		case "uuid":
			return randomUUID();
		case "string":
			if (currencyRegexColumns(table).has(column.name)) return "KES";
			if (urlLikeColumns(table).has(column.name)) {
				return `https://acme.test/${randomUUID().slice(0, 8)}`;
			}
			if (
				table.name === "agent_order_approvals" &&
				column.name === "approved_by_type"
			) {
				return "human";
			}
			if (
				table.name === "customer_meter_credit_adjustments" &&
				column.name === "reason"
			) {
				return "credit_expired";
			}
			return randomUUID()
				.replaceAll("-", "")
				.slice(0, Math.min(column.length ?? 16, 16));
		case "text":
			return "value";
		case "integer":
			return 1;
		case "bigint":
		case "id":
			return seed + 1;
		case "boolean":
			return false;
		case "timestamp":
		case "timestamptz":
			return column.name.includes("end") || column.name.includes("expires")
				? end
				: start;
		case "date":
			return "2026-11-20";
		case "json":
			return "[]";
		case "decimal":
			return "1";
		case "enum":
			return column.enumValues?.[0] ?? "";
	}
};

const applyWherePredicate = (
	row: RowMap,
	table: TableIR,
	where: ExpressionIR | undefined,
	seed: number,
): void => {
	if (!where) return;
	const columns = Object.values(table.columns);
	const byName = new Map(columns.map((column) => [column.name, column]));
	const visit = (expr: ExpressionIR) => {
		if (expr.kind === "logical" && expr.operator === "and") {
			for (const child of expr.expressions) visit(child);
			return;
		}
		if (
			expr.kind === "binary" &&
			expr.operator === "=" &&
			expr.left.kind === "column" &&
			expr.right.kind === "value"
		) {
			row[expr.left.name] = expr.right.value;
			return;
		}
		if (
			expr.kind === "binary" &&
			expr.operator === "!=" &&
			expr.left.kind === "column" &&
			expr.right.kind === "value"
		) {
			const disallowed = expr.right.value;
			const column = byName.get(expr.left.name);
			if (column?.type === "enum" && column.enumValues) {
				const alternative = column.enumValues.find(
					(value) => value !== disallowed,
				);
				if (alternative !== undefined) row[expr.left.name] = alternative;
			}
			return;
		}
		if (
			expr.kind === "in" &&
			expr.expression.kind === "column" &&
			expr.values.length > 0
		) {
			const first = expr.values[0];
			if (first !== undefined) row[expr.expression.name] = first;
			return;
		}
		if (expr.kind === "is_null" && expr.expression.kind === "column") {
			row[expr.expression.name] = null;
			return;
		}
		if (expr.kind === "is_not_null" && expr.expression.kind === "column") {
			const column = byName.get(expr.expression.name);
			if (
				column &&
				(row[column.name] === undefined || row[column.name] === null)
			) {
				row[column.name] = baseValueForColumn(table, column, seed);
			}
		}
	};
	visit(where);
};

const applyTableCheckConstraints = (table: TableIR, row: RowMap): void => {
	const at = new Date("2026-11-20T09:00:00.000Z");
	const later = new Date("2026-12-20T09:00:00.000Z");
	switch (table.name) {
		case "prices":
			row.type = "ONE_TIME";
			row.model = "FLAT";
			row.unit_amount = 100;
			row.billing_interval = null;
			row.billing_interval_count = null;
			row.trial_period_days = null;
			row.meter_id = null;
			row.usage_aggregation = null;
			row.transform_quantity_divide_by = null;
			break;
		case "discounts":
			row.type = "PERCENTAGE";
			row.percent_off = 10;
			row.amount_off = null;
			row.currency = "KES";
			row.duration = "ONCE";
			break;
		case "subscriptions":
			row.collection_method = "SEND_INVOICE";
			row.current_period_start = at;
			row.current_period_end = later;
			break;
		case "meters":
			row.aggregation = "COUNT";
			row.aggregation_property = null;
			break;
		case "invoices":
			row.subtotal = 100;
			row.tax = 0;
			row.discount = 0;
			row.total = 100;
			row.amount_paid = 0;
			row.amount_due = 100;
			row.finalized_at = null;
			break;
		case "checkout_sessions":
			if (row.public_token !== undefined && row.public_token !== null) {
				row.checkout_path = "/checkout/session";
				row.checkout_url = "https://acme.test/checkout/session";
			}
			row.completed_at = at;
			break;
		case "payment_intents":
			row.completed_at = at;
			row.canceled_at = at;
			break;
		case "agent_quotes":
			row.approval_required = true;
			break;
		case "agent_orders":
			row.approval_required = true;
			row.approval_count = 0;
			row.required_approvals = 1;
			row.approved_by_type = null;
			row.rejected_by_type = null;
			row.status = "REQUIRES_APPROVAL";
			break;
		case "agent_order_approvals":
			row.approved_by_type = "human";
			break;
		case "refunds":
		case "payouts":
			row.succeeded_at = at;
			row.failed_at = at;
			row.canceled_at = at;
			break;
		case "ledger_entries":
			row.provider = "DARAJA";
			break;
		case "benefit_grants":
			row.granted_at = at;
			row.revoked_at = at;
			break;
		case "subscription_seats":
			row.revoked_at = at;
			break;
		case "benefit_fulfillments":
			row.delivered_at = at;
			break;
		case "test_clocks":
			row.advance_target = later;
			row.failure = "{}";
			break;
		case "usage_alerts":
			row.meter_id = randomUUID();
			row.stop_at_limit = false;
			break;
		case "payment_attempts":
			row.asset_unit = row.currency ?? "KES";
			break;
		case "payment_attempt_match_keys":
			row.reserved = true;
			if (row.group_id !== undefined && row.group_id !== null) {
				row.offset = "0";
			} else if (row.offset !== undefined && row.offset !== null) {
				row.group_id = randomUUID();
			}
			break;
		case "payment_instance_state":
			row.singleton = true;
			break;
		case "provider_network_health":
			row.status = "healthy";
			break;
		default:
			break;
	}
};

const buildRowForKey = (target: KeyTarget, seed: number, tailOffset = 0) => {
	const row: RowMap = {};
	const columns = Object.values(target.table.columns);
	for (const column of columns) {
		if (column.autoIncrement) continue;
		if (!column.nullable && column.default === undefined) {
			row[column.name] = baseValueForColumn(target.table, column, seed);
		}
	}
	applyTableCheckConstraints(target.table, row);
	applyWherePredicate(row, target.table, target.where, seed);

	const stringExpectations: {
		column: string;
		expectedChars: number;
		expectedBytes: number;
	}[] = [];

	for (const column of target.columns) {
		if (column.autoIncrement) {
			if (target.kind === "primary_key") {
				row[column.name] = seed;
			}
			continue;
		}
		if (column.type === "string") {
			const generated = fullLengthStringFor(
				target.table,
				column,
				seed,
				tailOffset,
			);
			row[column.name] = generated.value;
			stringExpectations.push({
				column: column.name,
				expectedChars: generated.expectedChars,
				expectedBytes: generated.expectedBytes,
			});
		} else if (row[column.name] === undefined || row[column.name] === null) {
			row[column.name] = baseValueForColumn(target.table, column, seed);
		}
	}

	if (target.table.name === "payment_attempts") {
		row.asset_unit = row.currency ?? "KES";
	}
	if (
		target.table.name === "checkout_sessions" &&
		row.public_token !== undefined &&
		row.public_token !== null
	) {
		row.checkout_path = "/checkout/session";
		row.checkout_url = "https://acme.test/checkout/session";
	}
	if (target.table.name === "payment_attempt_match_keys") {
		if (row.group_id !== undefined && row.group_id !== null && !row.offset) {
			row.offset = "0";
		}
		if (row.offset !== undefined && row.offset !== null && !row.group_id) {
			row.group_id = randomUUID();
		}
	}

	return { row, stringExpectations };
};

describe("schema-wide MySQL InnoDB unique key byte lengths", () => {
	it("keeps every primary key and unique key across all tables within InnoDB's 3,072-byte utf8mb4 limit without prefixing or hash columns", () => {
		expect(schema.tables.length).toBeGreaterThan(0);
		expect(ALL_KEYS.length).toBeGreaterThan(0);

		for (const table of schema.tables) {
			const plan = planMysqlTable(table);
			expect(
				plan.columns.filter((col) => col.name.startsWith("senly_hash_")),
				`${table.name} must not require senly_hash_* emulation columns`,
			).toEqual([]);
			for (const index of plan.indexes) {
				for (const part of index.keyParts) {
					expect(
						part.prefix,
						`${table.name}.${index.name}.${part.column} must not be prefixed`,
					).toBeUndefined();
				}
			}
		}

		for (const target of ALL_KEYS) {
			const keyColNames = new Set(target.columns.map((column) => column.name));
			const markerBytes = hasMysqlMarker(target.where, keyColNames) ? 2 : 0;
			let totalBytes = markerBytes;
			for (const column of target.columns) {
				totalBytes += columnKeyBytes(column);
			}
			expect(
				totalBytes,
				`${target.table.name}.${target.name} exceeds ${INNODB_MAX_KEY_BYTES} bytes (${totalBytes})`,
			).toBeLessThanOrEqual(INNODB_MAX_KEY_BYTES);
		}
	});
});

describe.skipIf(integrationUnavailableReason() !== null).each(MYSQL_ENGINES)(
	"full-length unique keys on %s",
	(engine) => {
		let harness: MySQLHarness;

		beforeAll(async () => {
			harness = await createMySQLHarness(engine);
			await harness.apply(generateSQL({ dialect: "mysql", schema }).sql);
			await harness.apply(generateTriggers({ dialect: "mysql", schema }).sql);
		}, 300_000);

		afterAll(async () => {
			await harness?.teardown();
		}, 60_000);

		it("builds every primary key and unique key and enforces exact full-length values on every table", async () => {
			const conn = harness.connection;
			await conn.query("set foreign_key_checks = 0");
			try {
				let seed = 100;
				for (const target of ALL_KEYS) {
					if (target.table.mutationGuard?.operations.includes("insert")) {
						const [rows] = await conn.query<RowDataPacket[]>(
							"select count(*) as n from ??",
							[target.table.name],
						);
						expect(Number(rows[0]?.n)).toBe(target.table.initialRows?.length);
						continue;
					}
					seed += 7;
					const { row, stringExpectations } = buildRowForKey(target, seed, 0);
					await conn.query(`insert into \`${target.table.name}\` set ?`, [row]);

					if (stringExpectations.length > 0) {
						const selectParts = stringExpectations.map(
							(item, idx) =>
								`char_length(\`${item.column}\`) as chars_${idx}, octet_length(\`${item.column}\`) as bytes_${idx}`,
						);
						const whereParts: string[] = [];
						const whereParams: RowValue[] = [];
						for (const column of target.columns) {
							if (column.autoIncrement) continue;
							whereParts.push(`\`${column.name}\` = ?`);
							whereParams.push(row[column.name] ?? null);
						}
						const [rows] = await conn.query<RowDataPacket[]>(
							`select ${selectParts.join(", ")} from \`${target.table.name}\` where ${whereParts.join(" and ")}`,
							whereParams,
						);
						const [stored] = rows;
						expect(
							stored,
							`${target.table.name}.${target.name} full-length row readable`,
						).toBeDefined();
						for (const [idx, item] of stringExpectations.entries()) {
							expect(
								Number(stored?.[`chars_${idx}`]),
								`${target.table.name}.${target.name}.${item.column} char_length`,
							).toBe(item.expectedChars);
							expect(
								Number(stored?.[`bytes_${idx}`]),
								`${target.table.name}.${target.name}.${item.column} octet_length`,
							).toBe(item.expectedBytes);
						}
					}

					const { row: duplicate } = buildRowForKey(target, seed + 1, 0);
					for (const column of target.columns) {
						const original = row[column.name];
						if (original !== undefined) {
							duplicate[column.name] = original;
						}
					}
					if (target.table.name === "payment_attempts") {
						duplicate.asset_unit = duplicate.currency ?? "KES";
					}
					const refusal = await refusalOf(
						conn.query(`insert into \`${target.table.name}\` set ?`, [
							duplicate,
						]),
					);
					const expectedKeyName =
						target.kind === "primary_key"
							? "PRIMARY"
							: target.kind === "inline_unique"
								? (target.columns[0]?.name ?? target.name)
								: target.name.slice(0, 64);
					const pkColNames: string[] = [];
					for (const column of Object.values(target.table.columns)) {
						if (column.primaryKey) pkColNames.push(column.name);
					}
					const targetColNames = new Set(
						target.columns.map((column) => column.name),
					);
					const coveringKeyNames = new Set<string>([expectedKeyName]);
					if (
						target.kind !== "primary_key" &&
						pkColNames.length > 0 &&
						pkColNames.every((name) => targetColNames.has(name))
					) {
						coveringKeyNames.add("PRIMARY");
					}
					for (const other of target.table.uniques) {
						if (other.name === target.name) continue;
						const otherCols = other.columns.map((column) => column.name);
						if (
							!hasMysqlMarker(other.where, new Set(otherCols)) &&
							otherCols.length > 0 &&
							otherCols.every((name) => targetColNames.has(name))
						) {
							coveringKeyNames.add(other.name.slice(0, 64));
						}
					}
					expect(
						refusal.kind,
						`${target.table.name}.${target.name} rejects duplicate full-length key`,
					).toBe("unique");
					if (coveringKeyNames.size > 1) {
						expect(
							[...coveringKeyNames].some((name) => refusal.text.includes(name)),
							`${target.table.name}.${target.name} duplicate refusal names target or covering unique key (${refusal.text})`,
						).toBe(true);
						const [stats] = await conn.query<RowDataPacket[]>(
							"select count(*) as total from information_schema.statistics where table_schema = database() and table_name = ? and index_name = ? and non_unique = 0",
							[target.table.name, expectedKeyName],
						);
						expect(
							Number(stats[0]?.total ?? 0),
							`${target.table.name}.${expectedKeyName} exists as a unique index`,
						).toBeGreaterThan(0);
					} else {
						expect(
							refusal.text,
							`${target.table.name}.${target.name} duplicate refusal names target key`,
						).toContain(expectedKeyName);
					}

					if (
						stringExpectations.length > 0 &&
						target.table.name !== "payment_instance_state"
					) {
						for (const [colIdx, item] of stringExpectations.entries()) {
							const variedColumn = target.columns.find(
								(column) => column.name === item.column,
							);
							if (!variedColumn) continue;
							const { row: distinctRow } = buildRowForKey(
								target,
								seed + colIdx + 2,
								0,
							);
							for (const column of target.columns) {
								if (column.autoIncrement) continue;
								const original = row[column.name];
								if (original !== undefined) {
									distinctRow[column.name] = original;
								}
							}
							distinctRow[variedColumn.name] = fullLengthStringFor(
								target.table,
								variedColumn,
								seed,
								colIdx + 1,
							).value;
							if (target.table.name === "payment_attempts") {
								distinctRow.asset_unit = distinctRow.currency ?? "KES";
							}
							await conn.query(`insert into \`${target.table.name}\` set ?`, [
								distinctRow,
							]);
						}
					}

					await conn.query(`truncate table \`${target.table.name}\``);
				}
			} finally {
				await conn.query("set foreign_key_checks = 1");
			}
		}, 300_000);
	},
);
