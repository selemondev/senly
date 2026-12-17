import * as z from "zod";

import type { TestClockFailure } from "../../../../src/lanes/domain/contract";
import { localDateTimeMs } from "../discounts/write-form";
import { objectRoute } from "../events/search";
import type { ObjectRoute } from "../events/search";

const DAY_MS = 24 * 60 * 60 * 1000;

const ZONE_PARTS = new Map<string, Intl.DateTimeFormat>();

const wallClock = (at: Date, zone: string): number => {
	let format = ZONE_PARTS.get(zone);
	if (format === undefined) {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
		ZONE_PARTS.set(zone, format);
	}
	const parts: Record<string, number> = {};
	for (const part of format.formatToParts(at))
		parts[part.type] = Number(part.value);
	return (
		Date.UTC(
			parts.year ?? 0,
			(parts.month ?? 1) - 1,
			parts.day ?? 1,
			parts.hour ?? 0,
			parts.minute ?? 0,
			parts.second ?? 0,
		) +
		(at.getTime() % 1000)
	);
};

const plusZonedMonth = (at: Date, zone: string): Date => {
	const wall = new Date(wallClock(at, zone));
	const day = wall.getUTCDate();
	wall.setUTCDate(1);
	wall.setUTCMonth(wall.getUTCMonth() + 1);
	const lastDay = new Date(
		Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + 1, 0),
	).getUTCDate();
	wall.setUTCDate(Math.min(day, lastDay));
	const target = wall.getTime();
	const guess = target - (wallClock(new Date(target), zone) - target);
	return new Date(guess - (wallClock(new Date(guess), zone) - target));
};

export type AdvanceStep = "day" | "week" | "month";

export const ADVANCE_STEPS: ReadonlyArray<{
	step: AdvanceStep;
	label: string;
}> = [
	{ step: "day", label: "+1 day" },
	{ step: "week", label: "+1 week" },
	{ step: "month", label: "+1 month" },
];

export const advanceTarget = (
	frozenTime: string,
	step: AdvanceStep,
	zone: string,
): string => {
	const at = new Date(frozenTime);
	switch (step) {
		case "day":
			return new Date(at.getTime() + DAY_MS).toISOString();
		case "week":
			return new Date(at.getTime() + 7 * DAY_MS).toISOString();
		case "month":
			return plusZonedMonth(at, zone).toISOString();
	}
};

const pad = (value: number): string => String(value).padStart(2, "0");

export const localInputValue = (iso: string): string => {
	const at = new Date(iso);
	return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

export const defaultAdvanceInput = (frozenTime: string): string =>
	localInputValue(
		new Date(new Date(frozenTime).getTime() + DAY_MS).toISOString(),
	);

export const ADVANCE_TIME_REQUIRED = "Enter a date and time to advance to.";
export const ADVANCE_TIME_BACKWARDS =
	"Test clocks only move forward. Choose a time after the clock's current time.";

export const parseAdvanceTo = (
	text: string,
	frozenTime: string,
): { ok: true; to: string } | { ok: false; message: string } => {
	const ms = localDateTimeMs(text.trim());
	if (ms === null) return { ok: false, message: ADVANCE_TIME_REQUIRED };
	if (ms <= new Date(frozenTime).getTime()) {
		return { ok: false, message: ADVANCE_TIME_BACKWARDS };
	}
	return { ok: true, to: new Date(ms).toISOString() };
};

type DueEventType =
	| "renewal"
	| "reminder"
	| "trial_end"
	| "resume"
	| "incomplete_expiry"
	| "dunning"
	| "dunning_reminder"
	| "invoice_finalize"
	| "invoice_reminder"
	| "checkout_expiry"
	| "payment_status_check"
	| "meter_credit_expiry"
	| "refund_recheck"
	| "refund_status_check";

const DUE_EVENTS: Record<
	DueEventType,
	{
		label: string;
		record: string;
		objectType:
			| "subscription"
			| "invoice"
			| "checkout_session"
			| "payment_intent"
			| "meter_credit"
			| "refund";
	}
> = {
	renewal: {
		label: "Subscription renewal",
		record: "Subscription",
		objectType: "subscription",
	},
	reminder: {
		label: "Trial-ending or renewal reminder",
		record: "Subscription",
		objectType: "subscription",
	},
	trial_end: {
		label: "Trial end",
		record: "Subscription",
		objectType: "subscription",
	},
	resume: {
		label: "Subscription resume",
		record: "Subscription",
		objectType: "subscription",
	},
	incomplete_expiry: {
		label: "Incomplete subscription expiry",
		record: "Subscription",
		objectType: "subscription",
	},
	dunning: {
		label: "Unpaid invoice check",
		record: "Invoice",
		objectType: "invoice",
	},
	dunning_reminder: {
		label: "Payment reminder email",
		record: "Invoice",
		objectType: "invoice",
	},
	invoice_finalize: {
		label: "Invoice finalization",
		record: "Invoice",
		objectType: "invoice",
	},
	invoice_reminder: {
		label: "Invoice reminder",
		record: "Invoice",
		objectType: "invoice",
	},
	checkout_expiry: {
		label: "Checkout expiry",
		record: "Checkout session",
		objectType: "checkout_session",
	},
	payment_status_check: {
		label: "Payment status check",
		record: "Payment intent",
		objectType: "payment_intent",
	},
	meter_credit_expiry: {
		label: "Meter credit expiry",
		record: "Meter credit",
		objectType: "meter_credit",
	},
	refund_recheck: {
		label: "Refund reversal recheck",
		record: "Refund",
		objectType: "refund",
	},
	refund_status_check: {
		label: "Refund status check",
		record: "Refund",
		objectType: "refund",
	},
};

const isDueEventType = (type: string): type is DueEventType =>
	Object.hasOwn(DUE_EVENTS, type);

export type AdvanceFailure = {
	code: string;
	message: string;
	event: {
		type: string;
		label: string | null;
		record: string;
		id: string | null;
		route: ObjectRoute | null;
	} | null;
	failedAt: string | null;
};

const failureContextSchema = z.object({
	failed_at: z.number().nullable().catch(null),
	event: z
		.object({ type: z.string().min(1), id: z.string() })
		.nullable()
		.catch(null),
	cause: z
		.object({ code: z.string().min(1), message: z.string().min(1) })
		.nullable()
		.catch(null),
});

export const advanceFailure = (failure: TestClockFailure): AdvanceFailure => {
	const {
		cause,
		event,
		failed_at: failedAt,
	} = failureContextSchema.parse(failure.context);
	const id = event === null || event.id === "" ? null : event.id;
	const known =
		event !== null && isDueEventType(event.type)
			? DUE_EVENTS[event.type]
			: null;
	return {
		code: cause?.code ?? failure.code,
		message: cause?.message ?? failure.message,
		event:
			event === null
				? null
				: {
						type: event.type,
						label: known?.label ?? null,
						record: known?.record ?? "Record",
						id,
						route: known === null ? null : objectRoute(known.objectType, id),
					},
		failedAt:
			failedAt === null ? null : new Date(failedAt * 1000).toISOString(),
	};
};
