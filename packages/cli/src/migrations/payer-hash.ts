import { payerHash } from "@senly/core/security";
import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../commands/database";
import { type StepConnection, windowsOf } from "./run-steps";
import type { StepWindow } from "./step";

export const PAYMENT_METHODS = "payment_methods";
export const PAYER_HASH_BATCH = 1000;

export type PayerHashScope = "missing" | "stale";

const binder = (dialect: SqlDialect) => {
	const params: string[] = [];
	const bind = (value: string): string => {
		params.push(value);
		return dialect === "postgres" ? `$${params.length}` : "?";
	};
	return { bind, params };
};

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const readWindow = (
	dialect: SqlDialect,
	window: StepWindow,
	scope: PayerHashScope,
	columns: string,
) => {
	const q = (name: string) => quote(dialect, name);
	const { bind, params } = binder(dialect);
	const missing = scope === "missing" ? ` and ${q("payer_hash")} is null` : "";
	return {
		sql: `select ${columns} from ${q(PAYMENT_METHODS)} where ${q("id")} > ${bind(window.after)} and ${q("id")} <= ${bind(window.upTo)}${missing}`,
		params,
	};
};

export const missingPayerHashes = async (
	query: QueryFn,
	dialect: SqlDialect,
	window: StepWindow,
): Promise<number> => {
	const { sql, params } = readWindow(
		dialect,
		window,
		"missing",
		"count(*) as total",
	);
	return Number((await query(sql, params)).rows[0]?.total ?? 0);
};

export const hashPayerWindow = async (
	query: QueryFn,
	dialect: SqlDialect,
	instanceSecret: string,
	window: StepWindow,
	scope: PayerHashScope,
): Promise<number> => {
	const q = (name: string) => quote(dialect, name);
	const read = readWindow(
		dialect,
		window,
		scope,
		["id", "payer_type", "payer_identifier", "payer_hash"].map(q).join(", "),
	);
	const changed = (await query(read.sql, read.params)).rows
		.map((row) => ({
			id: String(row.id),
			stored: row.payer_hash,
			digest: payerHash(instanceSecret, {
				type: String(row.payer_type),
				value: String(row.payer_identifier),
			}),
		}))
		.filter(({ stored, digest }) => stored !== digest);
	if (changed.length === 0) return 0;
	const { bind, params } = binder(dialect);
	const cases = changed
		.map(({ id, digest }) => `when ${bind(id)} then ${bind(digest)}`)
		.join(" ");
	const ids = changed.map(({ id }) => bind(id)).join(", ");
	const missing = scope === "missing" ? ` and ${q("payer_hash")} is null` : "";
	await query(
		`update ${q(PAYMENT_METHODS)} set ${q("payer_hash")} = case ${q("id")} ${cases} end where ${q("id")} in (${ids})${missing}`,
		params,
	);
	return changed.length;
};

export const rehashPayers = async (
	connection: StepConnection,
	instanceSecret: string,
): Promise<number> => {
	let rehashed = 0;
	for await (const window of windowsOf(connection, {
		table: PAYMENT_METHODS,
		size: PAYER_HASH_BATCH,
	})) {
		if (window === null) continue;
		rehashed += await hashPayerWindow(
			connection.query,
			connection.dialect,
			instanceSecret,
			window,
			"stale",
		);
	}
	return rehashed;
};
