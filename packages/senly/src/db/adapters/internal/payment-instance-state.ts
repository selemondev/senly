import { SenlyError } from "@senly/errors";
import {
	stampPaymentInstanceMode,
	stateOfPaymentInstanceMode,
	transitionPaymentInstanceMode,
} from "@senly/machines";

import { runWithTransaction } from "@/core/context";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type {
	InternalAdapter,
	PaymentInstanceStateRecord,
	ProviderNetworkAccountRecord,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbPaymentInstanceState,
	DbProviderNetworkAccount,
} from "@/core/types/db/schema/db";

type PaymentInstanceStateMethodKeys =
	| "findPaymentInstanceState"
	| "stampPaymentInstanceMode"
	| "holdsPaymentsOffTestClock"
	| "holdsProviderRecords"
	| "hasRecentProviderAttempts"
	| "findProviderNetworkAccount"
	| "listProviderNetworkAccounts"
	| "pinProviderNetworkAccount";

const SINGLETON: Where[] = [{ field: "singleton", value: true }];

const paymentInstanceStateRecord = (
	row: DbPaymentInstanceState,
): PaymentInstanceStateRecord => ({ mode: row.mode, set_at: row.set_at });

const providerNetworkAccountRecord = (
	row: DbProviderNetworkAccount,
): ProviderNetworkAccountRecord => ({
	provider: row.provider,
	network: row.network,
	account: row.account,
	accepted_at: row.accepted_at,
	accepted_by: row.accepted_by,
});

export const createPaymentInstanceStateMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PaymentInstanceStateMethodKeys> => {
	const { adapter, create, findAll, findMany, findOne } = ctx;

	const hasRow = async (
		model: "payment_attempts" | "payment_receipts" | "provider_callbacks",
		where: Where[],
	) => (await findMany(model, where, { limit: 1, select: ["id"] })).length > 0;

	return {
		findPaymentInstanceState: async () => {
			const row = await findOne("payment_instance_state", SINGLETON);
			return row ? paymentInstanceStateRecord(row) : null;
		},

		stampPaymentInstanceMode: async (mode) =>
			runWithTransaction(adapter, async () => {
				transitionPaymentInstanceMode(
					stateOfPaymentInstanceMode(null),
					stampPaymentInstanceMode(mode),
				);
				try {
					await runWithTransaction(
						adapter,
						() => create("payment_instance_state", { singleton: true, mode }),
						{ nested: "savepoint" },
					);
				} catch (error) {
					if (!isUniqueConstraintViolation(error)) throw error;
				}
				const stored = await findOne("payment_instance_state", SINGLETON);
				if (!stored) {
					throw new SenlyError(
						"payment_instance_state has no row after inserting it; check that nothing deletes the payment_instance_state row.",
					);
				}
				return paymentInstanceStateRecord(stored);
			}),

		holdsPaymentsOffTestClock: async () => {
			const testClockIntentIds = (
				await findAll("payment_intents", [
					{ field: "test_clock_id", value: null, operator: "ne" },
				])
			).map((intent) => intent.id);
			const offTestClock: Where[] =
				testClockIntentIds.length === 0
					? []
					: [
							{
								field: "payment_intent_id",
								value: testClockIntentIds,
								operator: "not_in",
							},
						];
			const realReceipt: Where = { field: "simulated", value: false };
			return (
				(await hasRow("payment_attempts", offTestClock)) ||
				(await hasRow("payment_receipts", [
					realReceipt,
					{ field: "payment_intent_id", value: null },
				])) ||
				(await hasRow("payment_receipts", [realReceipt, ...offTestClock]))
			);
		},

		holdsProviderRecords: async (provider) =>
			(await hasRow("payment_attempts", [
				{ field: "provider", value: provider },
			])) ||
			(await hasRow("payment_receipts", [
				{ field: "provider", value: provider },
			])) ||
			(await hasRow("provider_callbacks", [
				{ field: "provider", value: provider },
			])),

		hasRecentProviderAttempts: async ({ except }, since) => {
			const networks = new Map<string, string[]>();
			for (const target of except) {
				const list = networks.get(target.provider) ?? [];
				list.push(target.network);
				networks.set(target.provider, list);
			}
			const recent: Where[] = [
				{ field: "created_at", value: since, operator: "gte" },
			];
			if (!networks.size) return hasRow("payment_attempts", recent);
			if (
				await hasRow("payment_attempts", [
					...recent,
					{
						field: "provider",
						value: [...networks.keys()],
						operator: "not_in",
					},
				])
			)
				return true;
			for (const [provider, active] of networks) {
				if (
					await hasRow("payment_attempts", [
						...recent,
						{ field: "provider", value: provider },
						{ field: "network", value: active, operator: "not_in" },
					])
				)
					return true;
			}
			return false;
		},
		findProviderNetworkAccount: async (provider, network) => {
			const row = await findOne("provider_network_accounts", [
				{ field: "provider", value: provider },
				{ field: "network", value: network },
			]);
			return row ? providerNetworkAccountRecord(row) : null;
		},

		listProviderNetworkAccounts: async () => {
			const pageSize = 200;
			const rows: ProviderNetworkAccountRecord[] = [];
			for (let offset = 0; ; offset += pageSize) {
				const page = await findMany("provider_network_accounts", [], {
					limit: pageSize,
					offset,
					sortBy: { field: "network", direction: "asc" },
				});
				for (const row of page) rows.push(providerNetworkAccountRecord(row));
				if (page.length < pageSize) return rows;
			}
		},

		pinProviderNetworkAccount: async (input) =>
			runWithTransaction(adapter, async () => {
				const where: Where[] = [
					{ field: "provider", value: input.provider },
					{ field: "network", value: input.network },
				];
				try {
					await runWithTransaction(
						adapter,
						() =>
							create("provider_network_accounts", {
								provider: input.provider,
								network: input.network,
								account: input.account,
								accepted_by: input.accepted_by ?? null,
							}),
						{ nested: "savepoint" },
					);
				} catch (error) {
					if (!isUniqueConstraintViolation(error)) throw error;
				}
				const [stored] = await findMany("provider_network_accounts", where, {
					limit: 1,
					lock: "share",
				});
				if (!stored) {
					throw new SenlyError(
						`provider_network_accounts has no row for ${input.provider}/${input.network} after inserting it.`,
					);
				}
				return providerNetworkAccountRecord(stored);
			}),
	};
};
