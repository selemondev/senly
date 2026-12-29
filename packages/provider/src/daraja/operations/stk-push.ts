import type { CollectInput, CollectPort, PayerResult } from "../../index";
import type { Connection } from "../http/connection";
import { validTransaction } from "../protocol/money";
import { tryNormalizePhoneNumber } from "../protocol/phone";
import { query, send } from "./dispatch";
import { createStkEvidence } from "./stk-callback";
import { verifyPrompt } from "./stk.machine";

const PROMPT_DURATION_MS = 5 * 60_000;

function preparePayer({ money, payer }: CollectInput): PayerResult {
	if (!validTransaction(money)) return { type: "refused", providerCode: "2" };
	if (!payer.phone) return { type: "needs_input", field: "phone" };
	const phone = tryNormalizePhoneNumber(payer.phone);
	return phone
		? { type: "ready", payer: { phone } }
		: { type: "refused", providerCode: "400.002.02" };
}

export function createStkPush(connection: Connection) {
	const { client, secret, scope, sourceIps } = connection;
	const evidence = createStkEvidence(secret, scope, sourceIps);
	const collect: CollectPort = {
		send: send(connection, "collect", async (input, signal) => {
			const prepared = preparePayer(input);
			if (prepared.type === "refused") return prepared;
			if (prepared.type !== "ready" || !prepared.payer.phone)
				return { type: "refused", providerCode: "400.002.02" };
			const { reference, money } = input;
			const phone = prepared.payer.phone;
			const now = new Date();
			const acknowledgement = await client.stkPush(
				{
					phone_number: phone,
					amount: money.amount,
					account_reference: reference,
					callback_token: evidence.token(reference, now),
				},
				{ signal },
			);
			return {
				type: "started",
				providerReference: acknowledgement.CheckoutRequestID,
				evidence: evidence.accepted(
					reference,
					acknowledgement.CheckoutRequestID,
					acknowledgement.MerchantRequestID,
					phone,
					money,
				),
				nextAction: {
					type: "approve_on_phone",
					expiresAt: new Date(now.getTime() + PROMPT_DURATION_MS),
				},
			};
		}),
		query: query(
			connection,
			"collect",
			verifyPrompt(connection, evidence.open),
		),
	};
	return {
		collect,
		preparePayer,
		callback: { verify: evidence.verify, handle: evidence.handle },
	};
}
