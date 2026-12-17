import { verifyWebhookFromRequest } from "@senlys/webhooks";
import { Pool } from "pg";

const db = new Pool({ connectionString: process.env.DATABASE_URL });

export async function POST(request: Request) {
	const result = await verifyWebhookFromRequest<{ id: string }>(request, {
		secret: process.env.SENLY_WEBHOOK_SECRET!,
	});

	if (!result.ok || !result.event?.id) {
		return new Response("Invalid webhook", { status: 400 });
	}

	try {
		await db.query(
			`INSERT INTO webhook_inbox (event_id, payload)
			 VALUES ($1, $2)
			 ON CONFLICT (event_id) DO NOTHING`,
			[result.event.id, result.body],
		);
	} catch {
		return new Response("Could not save webhook", { status: 503 });
	}

	return new Response(null, { status: 204 });
}
