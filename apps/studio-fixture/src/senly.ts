import { daraja } from "@senly/provider/daraja";
import { simulator } from "@senly/provider/testing";

import { createFixtureSenly } from "./create-senly";

export const senly = createFixtureSenly([simulator(daraja())]);

if (process.env.SENLY_INTROSPECT !== "1") {
	const context = await senly.$context;
	if (process.env.SENLY_STUDIO === "1") {
		Object.assign(context, {
			async emailDeliveries(invoiceId: string) {
				if (invoiceId !== "in_019b76a3-b980-7051-9de9-6fc03c3390e8") return [];
				return [
					{
						type: "invoice.paid",
						provider: "sendy",
						id: "72382",
						submittedAt: 1767225753,
						status: "bounced",
						detail: "Mailbox not found",
						deliveryAt: 1767225755,
					},
					{
						type: "invoice.finalized",
						provider: "sendy",
						id: "72381",
						submittedAt: 1767222002,
						status: "delivered",
						detail: null,
						deliveryAt: 1767222008,
					},
				];
			},
		});
	}
}
