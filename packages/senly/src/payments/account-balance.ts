import { ApiError } from "@senly/errors";
import { type Status, statusCodes } from "better-call";

import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import { nowUnix, realClock } from "@/core/context/clock";
import { accountBalanceSnapshot } from "@/core/payouts/account-balance-event";
import { checkProviderState } from "@/core/providers/configured";
import type { PaymentContext } from "@/core/types/context";

import {
	readConfiguredBalance,
	recordBalanceRequest,
} from "./inbound/configured";
import { providerResultError } from "./provider-errors";

export async function requestProviderBalance(
	ctx: PaymentContext,
	app?: string,
	signal?: AbortSignal,
) {
	const target = ctx.paymentRegistry.resolveBalance(app);
	if (target.kind === "adapter" && !target.active)
		throw ctx.paymentRegistry.refusal(target.provider, "operator");
	if (!target.available)
		throw new ApiError(
			"This account cannot receive balance requests.",
			"PAYMENT_CAPABILITY_UNSUPPORTED",
			409,
		);
	const reference = crypto.randomUUID();
	if (target.kind === "configured") await checkProviderState(ctx);
	const result =
		target.kind === "configured"
			? await target.registry.operations.balance(
					{ ...target.source, reference },
					AbortSignal.any([
						AbortSignal.timeout(
							PROVIDER_CALL_SETTINGS.timeoutMs["balance.request"],
						),
						...(signal ? [signal] : []),
					]),
				)
			: await ctx.paymentRegistry.calls(target.provider).balanceRequest(
					{
						reference,
						network: target.reports.network,
						purpose: target.purpose,
					},
					signal,
				);
	if (result.kind === "refused") {
		const reason =
			"error" in result
				? result.error
				: providerResultError(
						ctx,
						{
							provider: target.provider,
							network:
								target.kind === "adapter" ? target.reports.network : null,
						},
						"balance",
						result.providerCode,
						realClock.now(),
					);
		const status =
			"statusCode" in reason
				? Object.values(statusCodes).find(
						(value): value is Status => value === reason.statusCode,
					)
				: undefined;
		const error = new ApiError(reason.message, reason.code, status ?? 502, {
			action: reason.action,
			type: reason.type,
			url: reason.url,
		}).forProvider(
			target.kind === "configured" ? target.source.providerId : target.provider,
		);
		error.guidance = {
			action: reason.action,
			agent: reason.agent ?? {
				retry: "none",
				needs_customer: false,
				instruction: reason.action,
			},
		};
		throw error;
	}
	if (result.kind !== "started")
		throw new ApiError(
			"The provider did not confirm the balance request.",
			"PAYMENT_NETWORK_UNAVAILABLE",
			503,
		);
	if (target.kind === "configured" && "evidence" in result && result.evidence)
		await recordBalanceRequest(ctx, target.source, reference, result.evidence);
	return {
		object: "account_balance_request" as const,
		app: target.app,
		originator_conversation_id:
			"reference" in result ? (result.reference ?? reference) : reference,
		conversation_id: result.providerReference,
		requested_at: nowUnix(),
	};
}

export async function latestProviderBalance(ctx: PaymentContext, app?: string) {
	const target = ctx.paymentRegistry.resolveBalance(app);
	if (target.kind === "configured") await checkProviderState(ctx);
	const last =
		target.kind === "configured"
			? await readConfiguredBalance(ctx, target.source)
			: await target.reports.latest(target.purpose);
	if (last && last.app !== target.app)
		throw new Error("Balance account mismatch.");
	return last
		? accountBalanceSnapshot(last)
		: {
				object: "account_balance" as const,
				app: target.app,
				read_at: null,
				completed_at: null,
				accounts: [],
			};
}
