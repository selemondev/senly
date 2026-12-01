import { webhooks } from "@senly/core";
import type { SenlyWebhookEvent } from "@senly/core/schemas";

type ReceivedEvent = SenlyWebhookEvent<
	"customer.created" | "invoice.paid" | "payment_intent.succeeded"
>;

export async function receiveWebhook(request: Request, secret: string) {
	const result = await webhooks.verifyWebhookFromRequest<ReceivedEvent>(
		request,
		{ secret },
	);
	if (!result.ok) {
		return new Response(result.error.message, { status: 400 });
	}

	const event = result.event;
	switch (event.type) {
		case "customer.created":
			console.log(event.data.customer.email);
			break;
		case "invoice.paid":
			console.log(event.data.invoice.total, event.data.invoice.has_more_lines);
			break;
		case "payment_intent.succeeded":
			console.log(
				event.data.payment_intent.amount,
				event.data.payment_intent.currency,
			);
			break;
	}
	return new Response(null, { status: 204 });
}
