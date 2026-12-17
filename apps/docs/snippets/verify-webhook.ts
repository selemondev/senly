import { verifyWebhookFromRequest } from "@senlys/webhooks";

export async function POST(request: Request) {
	const result = await verifyWebhookFromRequest(request, {
		secret: process.env.SENLY_WEBHOOK_SECRET!,
	});

	if (!result.ok) {
		return new Response("Invalid webhook", { status: 400 });
	}

	console.log(result.event);

	return new Response(null, { status: 204 });
}
