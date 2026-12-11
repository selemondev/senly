import { DEFAULT_CURRENCY } from "@senly/shared";
import * as z from "zod";

import { getCurrentAdapter } from "@/core/context";
import { now } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type {
	SenlyPluginContext,
	SenlyPluginEventData,
} from "@/core/plugins/types";
import type { DBAdapter } from "@/core/types/db/adapter";
import { jsonValueSchema } from "@/core/utils/metadata";

type Model = Parameters<DBAdapter["findOne"]>[0]["model"];
// SAFETY: both tables are registered by the splits plugin, outside the core model map.
const RECEIPTS = "split_refund_receipts" as Model;
// SAFETY: plugin tables are resolved by the adapter at runtime.
const OUTBOX = "split_outbox" as Model;

// Serialize refunds and allocations even before the first ledger entry exists.
export async function lockSplitPayment(
	ctx: SenlyPluginContext,
	paymentIntentId: string,
) {
	const db = await getCurrentAdapter(ctx.adapter);
	await db.findMany({
		model: "payment_intents",
		where: [{ field: "id", value: stripPrefix(paymentIntentId) }],
		limit: 1,
		lock: "update",
	});
}

const receiptSchema = z.object({
	id: z.string(),
	amount: z.number().int().positive(),
	applied: z.union([z.boolean(), z.number()]).transform(Boolean),
});
export async function refundReceipts(
	ctx: SenlyPluginContext,
	paymentIntentId: string,
) {
	const db = await getCurrentAdapter(ctx.adapter);
	const receipts: z.output<typeof receiptSchema>[] = [];
	for (;;) {
		const rows = await db.findMany({
			model: RECEIPTS,
			where: [
				{ field: "payment_intent_id", value: paymentIntentId },
				{ field: "currency", value: DEFAULT_CURRENCY },
			],
			sortBy: { field: "created_at", direction: "asc" },
			offset: receipts.length,
			limit: 100,
		});
		receipts.push(...rows.map((row) => receiptSchema.parse(row)));
		if (rows.length < 100) return receipts;
	}
}

export async function recordRefund(
	ctx: SenlyPluginContext,
	paymentIntentId: string,
	id: string,
	amount: number,
	applied: boolean,
) {
	const db = await getCurrentAdapter(ctx.adapter);
	// SAFETY: the row matches splitRefundReceiptsSchema.
	await db.create({
		model: RECEIPTS,
		forceAllowId: true,
		data: {
			id,
			payment_intent_id: paymentIntentId,
			amount,
			currency: DEFAULT_CURRENCY,
			applied,
			created_at: now(),
		} as never,
	});
}

export async function markRefundApplied(ctx: SenlyPluginContext, id: string) {
	const db = await getCurrentAdapter(ctx.adapter);
	await db.update({
		model: RECEIPTS,
		where: [{ field: "id", value: id }],
		update: { applied: true },
	});
}

const workSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("event"),
		name: z.string(),
		data: z.record(z.string(), jsonValueSchema),
		objectId: z.string(),
		objectType: z.string(),
	}),
	z.object({
		type: z.literal("instant"),
		recipientId: z.string(),
		currency: z.literal(DEFAULT_CURRENCY),
	}),
	z.object({
		type: z.literal("release"),
		recipientId: z.string(),
		paymentIntentId: z.string(),
		due: z.number(),
	}),
]);
type Work = z.infer<typeof workSchema>;
const rowSchema = z.object({ id: z.string(), payload: workSchema });

// Write alongside the ledger change. Only remove the work after acknowledgement.
export async function stageWork(
	ctx: SenlyPluginContext,
	sourceId: string,
	id: string,
	payload: Work,
) {
	const db = await getCurrentAdapter(ctx.adapter);
	// SAFETY: this plugin row is validated when loaded by drainWork.
	await db.create({
		model: OUTBOX,
		forceAllowId: true,
		data: { id, source_id: sourceId, payload, created_at: now() } as never,
	});
}

export async function stageEvent(
	ctx: SenlyPluginContext,
	sourceId: string,
	name: string,
	data: SenlyPluginEventData,
	options: { objectId: string; objectType: string; idempotencyKey: string },
) {
	await stageWork(ctx, sourceId, options.idempotencyKey, {
		type: "event",
		name,
		data: z.record(z.string(), jsonValueSchema).parse(data),
		objectId: options.objectId,
		objectType: options.objectType,
	});
}

export async function drainWork(
	ctx: SenlyPluginContext,
	sourceId: string | undefined,
	send: (id: string, work: Exclude<Work, { type: "event" }>) => Promise<void>,
) {
	const db = await getCurrentAdapter(ctx.adapter);
	for (;;) {
		const rows = await db.findMany({
			model: OUTBOX,
			where: sourceId ? [{ field: "source_id", value: sourceId }] : [],
			limit: 100,
			sortBy: { field: "created_at", direction: "asc" },
		});
		let failure: unknown;
		for (const row of rows) {
			const { id, payload } = rowSchema.parse(row);
			try {
				if (payload.type === "event") {
					const { name, data, objectId, objectType } = payload;
					try {
						await ctx.events.emit(name, data, {
							objectId,
							objectType,
							idempotencyKey: id,
						});
					} catch (error) {
						if (!isUniqueConstraintViolation(error)) throw error;
						const previous =
							await ctx.internalAdapter.findEventByIdempotencyKey(id);
						if (
							previous?.type !== name ||
							(previous.object_id !== objectId &&
								previous.object_id !== stripPrefix(objectId))
						)
							throw error;
					}
				} else await send(id, payload);
				await db.delete({ model: OUTBOX, where: [{ field: "id", value: id }] });
			} catch (error) {
				if (sourceId) failure ??= error;
				else {
					ctx.logger.warn(
						"Split work will retry on the next sweep.",
						id,
						error,
					);
					await db.update({
						model: OUTBOX,
						where: [{ field: "id", value: id }],
						update: { created_at: now() },
					});
				}
			}
		}
		if (failure) throw failure;
		if (!sourceId || rows.length < 100) return;
	}
}
