import { ApiError } from "@senly/errors";

import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { nextSequenceValue } from "@/core/db/sequences";
import { stripPrefix } from "@/core/db/utils";
import {
	openWebhookSecret,
	signsWithInstanceKey,
	WebhookSecretUnreadableError,
} from "@/core/security/webhook-signing";
import type { DBAdapter, Where } from "@/core/types/db/adapter";

// Called inside the endpoint write transaction. The sequence serializes imports
// even when the first two endpoints are created concurrently in an empty database.
export async function assertUniqueWebhookSecret(
	adapter: DBAdapter,
	secret: string,
	instanceSecret: string,
	endpointId?: string,
) {
	const db = getAdapterOperations(adapter);
	await nextSequenceValue(db, "webhook_secret_import", "endpoints");
	const now = realClock.now();
	let cursor: string | undefined;
	for (;;) {
		const where: Where[] = [{ field: "deleted", value: false }];
		if (cursor) where.push({ field: "id", value: cursor, operator: "gt" });
		const rows = await db.findMany("webhook_endpoints", where, {
			limit: 100,
			sortBy: { field: "id", direction: "asc" },
			lock: "share",
			select: [
				"id",
				"secret_sealed",
				"previous_secret_sealed",
				"previous_secret_expires_at",
			],
		});
		for (const row of rows) {
			if (endpointId && stripPrefix(endpointId) === stripPrefix(row.id))
				continue;
			const keys = [row.secret_sealed];
			if (
				row.previous_secret_sealed &&
				row.previous_secret_expires_at &&
				row.previous_secret_expires_at > now
			)
				keys.push(row.previous_secret_sealed);
			for (const sealed of keys) {
				let current: string;
				try {
					current = openWebhookSecret(sealed, instanceSecret);
				} catch (error) {
					if (!(error instanceof WebhookSecretUnreadableError)) throw error;
					throw new ApiError(
						"Cannot check an existing signing key. Rotate unreadable endpoint secrets before importing a key.",
						"WEBHOOK_ENDPOINT_SECRET_UNREADABLE",
						409,
					);
				}
				if (signsWithInstanceKey(secret, current))
					throw new ApiError(
						"Another webhook endpoint already uses this signing key.",
						"DUPLICATE_WEBHOOK_SECRET",
						409,
					);
			}
		}
		if (rows.length < 100) return;
		cursor = rows.at(-1)?.id;
	}
}
