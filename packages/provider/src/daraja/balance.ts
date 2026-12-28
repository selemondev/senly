import * as z from "zod";

import type { StartResult, ProviderFunding, ProviderFact } from "../index";
import type { createDarajaClient } from "./client";
import { parseAccountBalanceResult } from "./contracts";
import { createEvidence } from "./evidence";
import { type DarajaApp, formatDarajaTimestamp } from "./protocol";
import { resultCallback } from "./result";
import type { ParsedB2CResult } from "./types";

const UTILITY = "Utility Account";
const WORKING = "Working Account";
const maxAgeMs = 15 * 60_000;
export function fundingFor(
	refund: boolean,
	payout: boolean,
	till: boolean,
): ProviderFunding | undefined {
	if (!refund && !payout) return;
	return {
		...(refund && { refund: { name: till ? WORKING : UTILITY, maxAgeMs } }),
		...(payout && { payout: { name: UTILITY, maxAgeMs } }),
	};
}
export function payoutBalanceFacts(
	account: string,
	payment: ParsedB2CResult,
): ProviderFact[] {
	if (!payment.success || payment.completed_at === undefined) return [];
	const asOf = new Date(payment.completed_at);
	const balances = [
		[UTILITY, payment.utility_account_funds],
		[WORKING, payment.working_account_funds],
		["Charges Paid Account", payment.charges_paid_account_funds],
	] as const;
	return balances.flatMap(([name, amount]) =>
		amount === undefined
			? []
			: [
					{
						kind: "balance",
						account,
						name,
						asOf,
						money: { currency: "KES", amount },
					},
				],
	);
}
export function createBalance(input: {
	client: Pick<ReturnType<typeof createDarajaClient>, "accountBalance">;
	account: string;
	app?: DarajaApp;
	url?: string;
	secret: string;
	scope: string;
	sourceIps: readonly string[];
	unsent: WeakSet<object>;
}) {
	const { account, app, url, client } = input;
	const proof = createEvidence(
		input.secret,
		input.scope,
		input.sourceIps,
		"daraja-balance-v1",
		z.never(),
	);
	const correlation = (
		reference: string,
		originator: string,
		conversation: string,
	) =>
		proof.digest(
			"balance-request",
			JSON.stringify([app, reference, originator, conversation]),
		);
	const result = resultCallback(!!url, proof, (parsed, reference) => {
		if (String(parsed.Result.ResultCode) !== "0") return "failed";
		const report = parseAccountBalanceResult(parsed);
		const { AccountBalance, BOCompletedTime } = report.result_parameters;
		if (
			!AccountBalance ||
			!BOCompletedTime ||
			report.completed_at === undefined ||
			formatDarajaTimestamp(report.completed_at) !== BOCompletedTime ||
			report.accounts.length !== AccountBalance.split("&").length
		)
			return null;
		const asOf = new Date(report.completed_at);
		const keys = new Set<string>();
		const facts = report.accounts.map(({ name, currency, available }) => {
			keys.add(JSON.stringify([name, currency]));
			return {
				kind: "balance" as const,
				account,
				name,
				asOf,
				money: { amount: available, currency },
			};
		});
		if (keys.size !== facts.length) return null;
		const evidence = correlation(
			reference,
			report.originator_conversation_id,
			report.conversation_id,
		);
		return { eventId: proof.digest("event", evidence), evidence, facts };
	});
	async function balance(
		{ reference }: { reference: string },
		signal: AbortSignal,
	): Promise<StartResult<{ reference: string; evidence: string }>> {
		if (!url || !app) return { kind: "not_sent", reason: "request_not_sent" };
		try {
			const ack = await client.accountBalance(
				{ app, ...result.urls(url, reference) },
				{ signal },
			);
			return {
				kind: "started",
				reference: ack.OriginatorConversationID,
				providerReference: ack.ConversationID,
				evidence: correlation(
					reference,
					ack.OriginatorConversationID,
					ack.ConversationID,
				),
			};
		} catch (error) {
			return error instanceof Object && input.unsent.has(error)
				? { kind: "not_sent", reason: "request_not_sent" }
				: { kind: "outcome_unknown" };
		}
	}
	return { balance: url ? balance : undefined, callback: result.callback };
}
