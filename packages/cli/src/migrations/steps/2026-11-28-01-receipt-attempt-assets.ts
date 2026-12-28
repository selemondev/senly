import { BUILT_IN_ASSETS } from "@senly/provider/stablecoins/catalog";
import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWindow, StepWrite } from "../step";

const ATTEMPTS = "payment_attempts";
const RECEIPTS = "payment_receipts";

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const rangeWhere = (dialect: SqlDialect, alias: string): string =>
	dialect === "postgres"
		? `${alias}."id" > $1 and ${alias}."id" <= $2`
		: `${alias}.\`id\` > ? and ${alias}.\`id\` <= ?`;

const currencyAssetOnReceipt = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	return `r.${q("id")} = a.${q("receipt_id")} and a.${q("flow")} = 'UNSOLICITED' and a.${q("network")} = r.${q("network")} and a.${q("asset_id")} = a.${q("currency")} and r.${q("asset_id")} <> a.${q("asset_id")} and r.${q("amount")} > 0`;
};

const assetSources = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	const text = (value: string) => {
		const literal = `'${value.replaceAll("'", "''")}'`;
		return dialect === "postgres"
			? literal
			: `_utf8mb4${literal} collate utf8mb4_bin`;
	};
	const registry = BUILT_IN_ASSETS.map(
		(asset) =>
			`select ${text(asset.network)} as ${q("network")}, ${text(asset.id)} as ${q("asset_id")}, ${text(asset.symbol)} as ${q("asset_symbol")}, ${asset.decimals} as ${q("asset_decimals")}, ${text(asset.unit)} as ${q("asset_unit")}`,
	).join(" union all ");
	const sibling = `select ${q("network")}, ${q("asset_id")}, max(${q("asset_symbol")}) as ${q("asset_symbol")}, max(${q("asset_decimals")}) as ${q("asset_decimals")}, max(${q("asset_unit")}) as ${q("asset_unit")} from ${q(ATTEMPTS)} where ${q("asset_id")} <> ${q("currency")} group by ${q("network")}, ${q("asset_id")}`;
	return `left join (${registry}) k on k.${q("network")} = r.${q("network")} and k.${q("asset_id")} = r.${q("asset_id")} left join (${sibling}) s on s.${q("network")} = r.${q("network")} and s.${q("asset_id")} = r.${q("asset_id")}`;
};

const unmovedAttempts = async (
	query: QueryFn,
	dialect: SqlDialect,
	window: StepWindow | null,
): Promise<number> => {
	const q = (name: string) => quote(dialect, name);
	const range = window === null ? "" : ` and ${rangeWhere(dialect, "a")}`;
	const params = window === null ? [] : [window.after, window.upTo];
	return Number(
		(
			await query(
				`select count(*) as total from ${q(ATTEMPTS)} a join ${q(RECEIPTS)} r on ${currencyAssetOnReceipt(dialect)}${range}`,
				params,
			)
		).rows[0]?.total ?? 0,
	);
};

const backfillSql = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	const paid = `r.${q("asset_amount")} * a.${q("amount")}`;
	const assetAmount =
		dialect === "postgres"
			? `div(${paid}, r.${q("amount")})`
			: `(${paid} - mod(${paid}, r.${q("amount")})) / r.${q("amount")}`;
	const target = dialect === "postgres" ? "" : "a.";
	const assignments = [
		`${target}${q("asset_id")} = r.${q("asset_id")}`,
		`${target}${q("asset_amount")} = ${assetAmount}`,
		...["asset_symbol", "asset_decimals", "asset_unit"].map(
			(column) =>
				`${target}${q(column)} = coalesce(k.${q(column)}, s.${q(column)}, a.${q(column)})`,
		),
	].join(", ");
	return dialect === "postgres"
		? `update ${q(ATTEMPTS)} as a set ${assignments} from ${q(RECEIPTS)} r ${assetSources(dialect)} where ${currencyAssetOnReceipt(dialect)} and ${rangeWhere(dialect, "a")}`
		: `update ${q(ATTEMPTS)} a join ${q(RECEIPTS)} r on ${currencyAssetOnReceipt(dialect)} ${assetSources(dialect)} set ${assignments} where ${rangeWhere(dialect, "a")}`;
};

const unknownAssetsSql = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	return `select a.${q("id")} as ${q("id")}, r.${q("network")} as ${q("network")}, r.${q("asset_id")} as ${q("asset_id")}, a.${q("asset_symbol")} as ${q("asset_symbol")}, a.${q("asset_decimals")} as ${q("asset_decimals")} from ${q(ATTEMPTS)} a join ${q(RECEIPTS)} r on ${currencyAssetOnReceipt(dialect)} ${assetSources(dialect)} where k.${q("asset_id")} is null and s.${q("asset_id")} is null and ${rangeWhere(dialect, "a")}`;
};

const writesFor = (
	dialect: SqlDialect,
	window: StepWindow | null,
): StepWrite[] =>
	window === null
		? []
		: [
				{
					done: async (query) =>
						(await unmovedAttempts(query, dialect, window)) === 0,
					run: async (query) => {
						const params = [window.after, window.upTo];
						for (const row of (await query(unknownAssetsSql(dialect), params))
							.rows) {
							process.stderr.write(
								`senly migrate: payment attempt ${String(row.id)} moves to asset ${String(row.asset_id)} on ${String(row.network)} but keeps symbol ${String(row.asset_symbol)} and ${String(row.asset_decimals)} decimals, because neither the stablecoin registry nor another attempt knows that asset\n`,
							);
						}
						await query(backfillSql(dialect), params);
					},
				},
			];

export const receiptAttemptAssets: MigrationStep = {
	id: "2026-11-28-01-receipt-attempt-assets",
	position: "after_diff",
	tables: [ATTEMPTS, RECEIPTS],
	window: { table: ATTEMPTS, size: 1000 },
	statements: () => [],
	writes: writesFor,
	isApplied: async (query, dialect) =>
		(await unmovedAttempts(query, dialect, null)) === 0,
};
