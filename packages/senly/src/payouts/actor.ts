import { ApiError } from "@senly/errors";

import type { SenlyOptions } from "@/core/types/init";

type PayoutOptions = NonNullable<SenlyOptions["payouts"]>;

export type PayoutAuthorizationRequest = Parameters<
	NonNullable<PayoutOptions["authorize"]>
>[0];

export const API_PAYOUT_ACTOR: PayoutAuthorizationRequest["actor"] = {
	type: "api",
	id: null,
};

export const authorizePayoutAction = async (
	options: SenlyOptions,
	request: Omit<PayoutAuthorizationRequest, "actor">,
) => {
	const authorize = options.payouts?.authorize;
	if (!authorize) return;
	if (await authorize({ ...request, actor: API_PAYOUT_ACTOR })) return;
	throw new ApiError(
		`The payout authorization check refused to ${request.action} a payout of ${request.amount.amount} ${request.amount.currency} minor units for customer ${request.customerId}`,
		"PAYOUT_NOT_AUTHORIZED",
		403,
	);
};
