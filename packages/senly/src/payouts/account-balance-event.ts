import { EventsEnum } from "@senly/shared";

import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import type { LastAccountBalance } from "@/core/providers/daraja/last-account-balance";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";

export const publishAccountBalanceUpdated = async (
	context: PaymentContext & { requestId?: string },
	balance: LastAccountBalance,
) => {
	const event = await context.internalAdapter.createEvent({
		type: EventsEnum.ACCOUNT_BALANCE_UPDATED,
		data: {
			account_balance: {
				object: "account_balance",
				app: balance.app,
				read_at: Math.floor(balance.recorded_at / 1000),
				completed_at: balance.completed_at ?? null,
				accounts: balance.accounts,
			},
		},
		object_type: "account_balance",
		object_id: balance.app,
		api_version: DEFAULT_VERSION,
		request_id: context.requestId,
		idempotency_key: `ik_${crypto.randomUUID()}`,
	});
	await runPostCommitEffects(
		{ context },
		{ event, scope: "account_balance.updated" },
	);
};
