import * as z from "zod";

import type { CollectPort } from "../contract";
import { decimalAmount, matchesAmount, readMoney } from "../payments/decimal";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import type { Merchant } from "./account";
import { verifyCheckout } from "./checkout.machine";
import { type Connection, read } from "./client";
import { type Channel, corridor } from "./methods";
import { query, unavailable, write } from "./operations";
import { readCharge } from "./payment";
import { opened, payment, reference, session } from "./records";

const email = z.email().optional();

export function collection(
	connection: Connection,
	merchant: Merchant,
): CollectPort<Channel> {
	const { config, mode } = connection;
	return {
		async send(input, signal) {
			const request = write(connection, "collect", input, signal);
			if (
				!reference.safeParse(input.reference).success ||
				!email.safeParse(input.payer.email).success
			)
				return request.refuse("invalid_request");
			const { money, payer } = input;
			const { currency } = money;
			const channels = await merchant.available(
				input.channel,
				currency,
				signal,
			);
			if (!channels) return request.notSent();
			if (!channels.length) return request.refuse("PAYMENT_METHOD_NOT_ENABLED");
			const rails = channels.map((channel) => corridor(channel, currency));
			const tag = connection.tag(input.reference, money, channels);
			return request.send(
				{
					reference: input.reference,
					pricing: {
						price_type: "fixed",
						amount: decimalAmount(money),
						currency,
					},
					billing_currency: currency,
					...(rails.includes("USD_CARD")
						? {
								payment_method_options: {
									USD_CARD: { currencies: [currency] },
								},
							}
						: { payment_method_types: rails }),
					metadata: { senly: tag, senly_channels: channels.join(",") },
					customer: payer.email ? { email: payer.email } : undefined,
					success_url: config.successUrl,
					cancel_url: config.cancelUrl,
				},
				opened,
				(data) => {
					if (
						!connection.owns(data) ||
						data.reference !== input.reference ||
						(mode === "live" &&
							data.checkout_url.startsWith("https://sandbox-")) ||
						(data.currency && data.currency !== currency) ||
						(data.billing_currency && data.billing_currency !== currency) ||
						(data.amount && !matchesAmount(money, data.amount)) ||
						(data.metadata &&
							(data.metadata.senly !== tag ||
								data.metadata.senly_channels.join(",") !== channels.join(",")))
					)
						return;
					return {
						type: "started",
						providerReference: data.checkout_id,
						nextAction: { type: "redirect", url: data.checkout_url },
					} as const;
				},
			);
		},
		query: query(
			connection,
			"collect",
			async (log, { providerReference: id, reference: ref }, signal) => {
				if (id === null) return { status: "pending" };
				const result = await read(
					connection,
					log,
					signal,
					`/checkout-sessions/${id}`,
					session,
				);
				if (result.type !== "accepted") return unavailable(log, result.type);
				const record = result.data;
				const total = readMoney(record.amount, record.currency);
				if (!total || total.amount <= 0) return incompleteEvidence();
				const proof = await verifyCheckout(
					connection,
					id,
					ref,
					record,
					total,
					async (paymentId) => {
						const detail = await read(
							connection,
							log,
							signal,
							`/payments/${paymentId}`,
							payment,
						);
						if (detail.type === "accepted") return detail.data;
						unavailable(log, detail.type);
					},
				);
				if (
					proof.status !== "succeeded" ||
					!proof.refundable ||
					total.currency === "USD"
				)
					return proof;
				const charge = await readCharge(
					connection,
					log,
					signal,
					proof.transactionId,
					ref,
				);
				if (charge.type === "mismatch") return conflictingEvidence();
				if (charge.type !== "accepted") return unavailable(log, charge.type);
				if (
					charge.source.status !== "succeeded" ||
					charge.source.metadata.senly !== record.metadata.senly
				)
					return conflictingEvidence();
				return {
					...proof,
					refundable: charge.source.settlement_currency === total.currency,
				};
			},
		),
	};
}
