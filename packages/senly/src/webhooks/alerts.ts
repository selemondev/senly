import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

export type WebhookAlert = {
	type: "webhook.alert";
	to: string;
	endpointId: string;
	state: "failing" | "disabled";
	status: number | null;
};

export async function queueWebhookAlert(
	ctx: PaymentContext,
	queues: InternalQueues,
	alert: Pick<WebhookAlert, "endpointId" | "state" | "status">,
	deliveryId: string,
) {
	const to = ctx.options.webhooks?.alertEmail;
	if (!to) return;
	const data: WebhookAlert = { type: "webhook.alert", to, ...alert };
	try {
		if (!queues.email) throw new Error("Email queue unavailable");
		await queues.email.add("email:webhook.alert", data, {
			jobId: ["webhook-alert", alert.state, deliveryId].join("-"),
		});
	} catch (error) {
		ctx.logger.error(
			error instanceof Error
				? error
				: new Error("Unable to queue webhook alert"),
			{ details: { operation: "webhook.alert", endpointId: alert.endpointId } },
		);
	}
}

export function webhookAlertEmail(alert: WebhookAlert) {
	const subject = "Senly webhook endpoint " + alert.state;
	const outcome =
		alert.status === null ? "No HTTP response" : "HTTP " + alert.status;
	const text = `Webhook endpoint ${alert.endpointId} is ${alert.state}. ${outcome}. Check the delivery in Studio before replaying it.`;
	return {
		to: alert.to,
		subject,
		text,
		html:
			"<p>" +
			text
				.replaceAll("&", "&amp;")
				.replaceAll("<", "&lt;")
				.replaceAll(">", "&gt;") +
			"</p>",
	};
}
