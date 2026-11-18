import { webhooks } from "@senly/core";

type SenlyEvent = {
	id: string;
	type: string;
	object_type: string | null;
	object_id: string | null;
	created_at: number;
};

export async function receiveWebhook(request: Request, secret: string) {
	const result = await webhooks.verifyWebhookFromRequest<SenlyEvent>(request, {
		secret,
	});
	if (!result.ok) {
		return new Response(result.error.message, { status: 400 });
	}

	const { id, type, created_at } = result.event;
	console.log(id, type, created_at);
	return new Response(null, { status: 204 });
}
