import { verifyWebhookFromRequest } from "@senly/webhooks";

export async function POST(req: Request) {
	const result = await verifyWebhookFromRequest(req, {
		secret: process.env.SENLY_WEBHOOK_SECRET!,
	});
	if (!result.ok) {
		return new Response("Invalid signature", { status: 400 });
	}
	console.log(result.event);
	return new Response("OK");
}
