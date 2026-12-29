import * as z from "zod";

import type { ProviderFact, ProviderFunding, StartResult } from "../../index";
import { defineProviderLog } from "../../index";
import { createEvidence } from "../callbacks/evidence";
import { resultCallback } from "../callbacks/result";
import { parseAccountBalanceResult } from "../contracts";
import type { Connection } from "../http/connection";
import type { ParsedB2CResult } from "../protocol/messages";
import { formatTimestamp } from "../protocol/time";

const UTILITY_ACCOUNT = "Utility Account";
const WORKING_ACCOUNT = "Working Account";
const maxAgeMs = 15 * 60_000;
export function fundingFor(
	refund: boolean,
	payout: boolean,
	till: boolean,
): ProviderFunding | undefined {
	if (!refund && !payout) return;
	return {
		...(refund && {
			refund: { name: till ? WORKING_ACCOUNT : UTILITY_ACCOUNT, maxAgeMs },
		}),
		...(payout && { payout: { name: UTILITY_ACCOUNT, maxAgeMs } }),
	};
}
export function payoutBalanceFacts(
	account: string,
	payment: ParsedB2CResult,
): ProviderFact[] {
	if (!payment.success || payment.completed_at === undefined) return [];
	const asOf = new Date(payment.completed_at);
	const balances = [
		[UTILITY_ACCOUNT, payment.utility_account_funds],
		[WORKING_ACCOUNT, payment.working_account_funds],
		["Charges Paid Account", payment.charges_paid_account_funds],
	] as const;
	return balances.flatMap(([name, amount]) =>
		amount === undefined
			? []
			: [
					{
						type: "balance",
						account,
						name,
						asOf,
						money: { currency: "KES", amount },
					},
				],
	);
}
export function createBalance(input: Connection, url?: string) {
	const { account, client, settings } = input;
	const app = settings.balance ? "primary" : "b2c";
	const callbackEvidence = createEvidence(
		input,
		"daraja-balance-v1",
		z.never(),
	);
	const balanceRequestDigest = (
		reference: string,
		originator: string,
		conversation: string,
	) =>
		callbackEvidence.digest(
			"balance-request",
			JSON.stringify([app, reference, originator, conversation]),
		);
	const result = resultCallback(
		!!url,
		callbackEvidence,
		(parsed, reference) => {
			if (String(parsed.Result.ResultCode) !== "0") return "failed";
			const report = parseAccountBalanceResult(parsed);
			const { AccountBalance, BOCompletedTime } = report.result_parameters;
			if (
				!AccountBalance ||
				!BOCompletedTime ||
				report.completed_at === undefined ||
				formatTimestamp(report.completed_at) !== BOCompletedTime ||
				report.accounts.length !== AccountBalance.split("&").length
			)
				return null;
			const asOf = new Date(report.completed_at);
			const accountCurrencyPairs = new Set<string>();
			const facts = report.accounts.map(({ name, currency, available }) => {
				accountCurrencyPairs.add(JSON.stringify([name, currency]));
				return {
					type: "balance" as const,
					account,
					name,
					asOf,
					money: { amount: available, currency },
				};
			});
			if (accountCurrencyPairs.size !== facts.length) return null;
			const evidence = balanceRequestDigest(
				reference,
				report.originator_conversation_id,
				report.conversation_id,
			);
			return {
				eventId: callbackEvidence.digest("event", evidence),
				evidence,
				facts,
			};
		},
	);
	async function balance(
		{ reference }: { reference: string },
		signal: AbortSignal,
	): Promise<StartResult<{ reference: string; evidence: string }>> {
		if (!url) return { type: "not_sent", reason: "request_not_sent" };
		const log = defineProviderLog({
			action: "daraja.balance.send",
			provider: { provider: input.key },
			details: { app, mode: input.mode },
		});
		try {
			const acknowledgement = await client.accountBalance(
				{ app, ...result.urls(url, reference) },
				{ signal },
			);
			log.info("Daraja accepted the balance request.", { outcome: "started" });
			return {
				type: "started",
				reference: acknowledgement.OriginatorConversationID,
				providerReference: acknowledgement.ConversationID,
				evidence: balanceRequestDigest(
					reference,
					acknowledgement.OriginatorConversationID,
					acknowledgement.ConversationID,
				),
			};
		} catch (error) {
			const outcome = input.sendFailure(error);
			log.warn("Daraja did not confirm the balance request.", {
				outcome: "degraded",
				details: { type: outcome.type },
			});
			return outcome;
		}
	}
	return { balance: url ? balance : undefined, callback: result.callback };
}
