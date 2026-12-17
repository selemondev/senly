import * as z from "zod";

import { expireMeterCreditWithState } from "@/core/benefits/credit-expiry";
import { now } from "@/core/context/clock";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

const METER_CREDIT_EXPIRY_CURSOR_KEY = "sweep:meter_credit_expiry:cursor";

const meterCreditExpiryCursorSchema = z.object({
	expiry_due_at: z.coerce.date(),
	id: z.string().min(1),
});

const warnMeterCreditExpiryCursorFailure = (
	context: PaymentContext,
	action: string,
	message: string,
	cause: unknown,
) => {
	context.logger.warn(message, {
		domain: "queue",
		action,
		outcome: "degraded",
		error:
			cause instanceof Error
				? { name: cause.name, message: cause.message }
				: { message: String(cause) },
		details: { operation: "meter_credit_expiry_sweep" },
	});
};

const readMeterCreditExpiryCursor = async (context: PaymentContext) => {
	try {
		return meterCreditExpiryCursorSchema.safeParse(
			await context.options.redis.get(METER_CREDIT_EXPIRY_CURSOR_KEY),
		).data;
	} catch (error) {
		warnMeterCreditExpiryCursorFailure(
			context,
			"meter_credit_expiry.cursor_read_failed",
			"Meter credit expiry sweep could not read its saved position; this run starts from the oldest due credit",
			error,
		);
		return undefined;
	}
};

const saveMeterCreditExpiryCursor = async (
	context: PaymentContext,
	after: { expiry_due_at: Date; id: string } | undefined,
) => {
	const { redis } = context.options;
	try {
		if (after) {
			await redis.set(METER_CREDIT_EXPIRY_CURSOR_KEY, {
				expiry_due_at: after.expiry_due_at.toISOString(),
				id: after.id,
			});
		} else {
			await redis.del(METER_CREDIT_EXPIRY_CURSOR_KEY);
		}
	} catch (error) {
		warnMeterCreditExpiryCursorFailure(
			context,
			"meter_credit_expiry.cursor_write_failed",
			"Meter credit expiry sweep could not save its position; the next run starts from the last saved position",
			error,
		);
	}
};

export const expireDueMeterCredits = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	limit: number,
) => {
	const before = now();
	const scanCap = limit * 10;
	const expiryContext = { ...context, internalAdapter, adapter };
	let after: { expiry_due_at: Date; id: string } | undefined =
		await readMeterCreditExpiryCursor(context);
	let due = 0;
	let expired = 0;
	let failed = 0;
	let reachedEnd = false;
	while (expired < limit && due < scanCap) {
		const size = Math.min(limit, scanCap - due);
		const page = await internalAdapter.findMeterCreditsDueForExpiry(
			before,
			size,
			after,
		);
		let scanned = 0;
		for (const row of page) {
			if (expired >= limit) break;
			due += 1;
			scanned += 1;
			after = { expiry_due_at: row.expiry_due_at, id: row.id };
			try {
				const taken = await expireMeterCreditWithState(
					expiryContext,
					row.credit_id,
				);
				if (taken > 0) expired += 1;
			} catch (error) {
				failed += 1;
				context.logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{
						details: {
							operation: "meter_credit_expiry_sweep",
							creditId: row.credit_id,
						},
					},
				);
			}
		}
		if (page.length < size && scanned === page.length) {
			reachedEnd = true;
			break;
		}
	}
	if (reachedEnd) {
		await saveMeterCreditExpiryCursor(context, undefined);
	} else if (after) {
		await saveMeterCreditExpiryCursor(context, after);
	}
	return { due, expired, failed };
};
