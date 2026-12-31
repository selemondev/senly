import { EventsEnum } from "@senly/shared";

import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import type { AccountBalanceReport } from "@/core/payments/contract";
import type { PaymentContext } from "@/core/types/context";

export const accountBalanceSnapshot = (balance: AccountBalanceReport) => ({
	object: "account_balance" as const,
	app: balance.app,
	read_at: Math.floor(balance.recorded_at / 1000),
	completed_at:
		balance.completed_at === undefined
			? null
			: Math.floor(balance.completed_at / 1000),
	accounts: balance.accounts,
});

export const publishAccountBalanceUpdated = async (
	context: PaymentContext & { requestId?: string },
	balance: AccountBalanceReport,
) => {
	const event = await context.internalAdapter.createEvent({
		type: EventsEnum.ACCOUNT_BALANCE_UPDATED,
		data: {
			account_balance: accountBalanceSnapshot(balance),
		},
		object_type: "account_balance",
		object_id: balance.app,
		api_version: context.version,
		request_id: context.requestId,
		idempotency_key: `ik_${crypto.randomUUID()}`,
	});
	await runPostCommitEffects(
		{ context },
		{ event, scope: "account_balance.updated" },
	);
};
