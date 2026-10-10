// Read only: a violation is an alert, never an auto-correction. A windowed variant must
// window by whole `entry_group_id` sets, or it reports false imbalances.

import { LedgerAccount, LedgerDirection } from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import type { LedgerLeg, Violation } from "@/core/invariants";
import {
	checkInvariants,
	conservation,
	integerMoney,
	taxLiability,
} from "@/core/invariants";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

const findSuspectGroups = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Set<string>> => {
	const { countBy, sumBy } = getAdapterOperations(adapter);
	const legCounts = await countBy("ledger_entries", "entryGroupId");
	const sumByGroup = async (direction: LedgerDirection) =>
		new Map(
			(
				await sumBy("ledger_entries", "entryGroupId", "amount", [
					{ field: "direction", value: direction },
				])
			).map(({ key, sum }) => [String(key), sum]),
		);
	const debits = await sumByGroup(LedgerDirection.DEBIT);
	const credits = await sumByGroup(LedgerDirection.CREDIT);

	const suspects = new Set<string>();
	for (const { key, count } of legCounts) {
		const group = String(key);
		if (count < 2 || (debits.get(group) ?? 0) !== (credits.get(group) ?? 0)) {
			suspects.add(group);
		}
	}

	const nonPositive = await countBy("ledger_entries", "entryGroupId", [
		{ field: "amount", value: 0, operator: "lte" },
	]);
	for (const { key } of nonPositive) suspects.add(String(key));

	const currencies = await countBy("ledger_entries", "currency");
	if (currencies.length > 1) {
		const seen = new Set<string>();
		for (const { key: currency } of currencies) {
			const groups = await countBy("ledger_entries", "entryGroupId", [
				{ field: "currency", value: currency },
			]);
			for (const { key } of groups) {
				const group = String(key);
				if (seen.has(group)) suspects.add(group);
				seen.add(group);
			}
		}
	}
	return suspects;
};

const readGroupLegs = async (
	adapter: DBAdapter | DBTransactionAdapter,
	entryGroupId: string,
): Promise<LedgerLeg[]> => {
	const { count, findMany } = getAdapterOperations(adapter);
	const where = [{ field: "entryGroupId", value: entryGroupId }];
	const rows = await findMany("ledger_entries", where, {
		limit: await count("ledger_entries", where),
	});
	return rows.map((row) => ({
		entryGroupId: row.entryGroupId,
		account: row.account,
		direction: row.direction,
		amount: row.amount,
		currency: row.currency,
		sourceType: row.sourceType,
		sourceId: row.sourceId,
	}));
};

const readVatTotalsBySource = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<LedgerLeg[]> => {
	const { sumBy } = getAdapterOperations(adapter);
	const totals: LedgerLeg[] = [];
	for (const direction of [LedgerDirection.CREDIT, LedgerDirection.DEBIT]) {
		const bySource = await sumBy("ledger_entries", "sourceType", "amount", [
			{ field: "account", value: LedgerAccount.VAT_PAYABLE },
			{ field: "direction", value: direction },
		]);
		for (const { key, sum } of bySource) {
			totals.push({
				entryGroupId: `${LedgerAccount.VAT_PAYABLE}:${direction}:${key}`,
				account: LedgerAccount.VAT_PAYABLE,
				direction,
				amount: sum,
				currency: "KES",
				sourceType: String(key),
				sourceId: "",
			});
		}
	}
	return totals;
};

export const checkLedgerConservation = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const suspectLegs: LedgerLeg[] = [];
	for (const group of await findSuspectGroups(adapter)) {
		suspectLegs.push(...(await readGroupLegs(adapter, group)));
	}
	return [
		...checkInvariants({ ledgerLegs: suspectLegs }, [
			conservation,
			integerMoney,
		]),
		...checkInvariants({ ledgerLegs: await readVatTotalsBySource(adapter) }, [
			taxLiability,
		]),
	];
};
