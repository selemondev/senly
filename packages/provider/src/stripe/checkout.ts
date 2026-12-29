import * as z from "zod";

import type { CollectPort, ProviderHealth } from "../index";
import { incompleteEvidence } from "../payments/lifecycle";
import { verifyCheckout } from "./checkout.machine";
import type { Connection } from "./client";
import { apiErrors } from "./errors";
import { createQuery, createSend } from "./operations";

const email = z.email().optional();

export function collection(
	connection: Connection,
	checkCharges: (signal: AbortSignal) => Promise<ProviderHealth>,
): CollectPort<"card"> {
	const { config, records } = connection;
	return {
		send: createSend(
			connection,
			"collect",
			async (input, { api, signal, metadata, options }) => {
				if (!email.safeParse(input.payer.email).success)
					return { type: "refused", providerCode: "invalid_request" };
				const health = await checkCharges(signal);
				if (health.status === "inconclusive")
					return { type: "not_sent", reason: "request_not_sent" };
				if (health.status === "failed")
					return {
						type: "refused",
						providerCode:
							health.code === apiErrors.STRIPE_CHARGES_DISABLED.code
								? "charges_disabled"
								: "credentials",
					};

				const { money, reference } = input;
				const response = await api.checkout.sessions.create(
					{
						mode: "payment",
						allowed_payment_method_types: ["card"],
						adaptive_pricing: { enabled: false },
						client_reference_id: reference,
						customer_email: input.payer.email,
						metadata,
						payment_intent_data: { metadata },
						line_items: [
							{
								quantity: 1,
								price_data: {
									currency: money.currency.toLowerCase(),
									unit_amount: money.amount,
									product_data: { name: "Payment" },
								},
							},
						],
						success_url: config.successUrl,
						cancel_url: config.cancelUrl,
					},
					options,
				);

				const { data } = records.opened.safeParse(response);
				if (
					!data ||
					data.client_reference_id !== reference ||
					data.metadata.senly_reference !== reference ||
					data.currency !== money.currency ||
					data.amount_total !== money.amount
				)
					return { type: "outcome_unknown" };

				return {
					type: "started",
					providerReference: data.id,
					nextAction: { type: "redirect", url: data.url },
				};
			},
		),

		query: createQuery(connection, "collect", async (api, id, reference) => {
			const response = await api.checkout.sessions.retrieve(id, {
				expand: ["payment_intent.latest_charge"],
			});
			const { data: session } = records.session.safeParse(response);
			if (!session) return incompleteEvidence();
			return verifyCheckout(connection, { session, id, reference });
		}),
	};
}
