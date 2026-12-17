import {
	InvalidDunningConfigError,
	InvalidDunningOverrideError,
} from "@senly/errors";
import * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import { currencySupportsPushPrompt } from "@/core/providers/catalog";
import type { SenlyOptions } from "@/core/types/init";

import type { ZonedParts } from "./zoned-time";
import { addZonedDays, fromZonedParts, zonedParts } from "./zoned-time";

export type RetryClass =
	| "funds"
	| "unreachable"
	| "declined"
	| "provider"
	| "stop";

export type DunningEndAction = "UNPAID" | "CANCEL" | "PAST_DUE";

const DUNNING_END_ACTIONS: readonly DunningEndAction[] = [
	"UNPAID",
	"CANCEL",
	"PAST_DUE",
];

export type ResolvedDunningConfig = {
	retryDelaysDays: readonly number[];
	retryHours: { start: number; end: number };
	spreadMinutes: number;
	paydayWindow: { fromDay: number; toDay: number } | false;
	emails: {
		paymentFailed: boolean;
		retryUpcoming: false | { leadHours: number };
		unpaid: boolean;
	};
	invoiceReminders: {
		offsetsDays: readonly number[];
		uncollectibleAfterDays: number;
	};
	endAction: DunningEndAction;
};

export const DEFAULT_DUNNING_CONFIG: ResolvedDunningConfig = {
	retryDelaysDays: [1, 3, 5, 7],
	retryHours: { start: 8, end: 20 },
	spreadMinutes: 60,
	paydayWindow: { fromDay: 25, toDay: 5 },
	emails: {
		paymentFailed: true,
		retryUpcoming: { leadHours: 24 },
		unpaid: true,
	},
	invoiceReminders: {
		offsetsDays: [-3, 0, 3],
		uncollectibleAfterDays: 7,
	},
	endAction: "UNPAID",
};

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

const RETRY_CLASSES = new Map<string, RetryClass>([
	["insufficient_funds", "funds"],
	["daily_limit_exceeded", "funds"],
	["customer_unreachable", "unreachable"],
	["transaction_expired", "unreachable"],
	["transaction_cancelled", "declined"],
	["invalid_pin", "declined"],
	["unknown_error", "declined"],
	["transaction_in_progress", "provider"],
	["provider_unavailable", "provider"],
	["provider_timeout", "provider"],
	["rate_limit_exceeded", "provider"],
	["internal_server_error", "provider"],
	["invalid_credentials", "provider"],
	["invalid_access_token", "provider"],
	["payment_initiation_failed", "provider"],
	["payment_method_inactive", "provider"],
	["merchant_balance_limit_exceeded", "provider"],
	["invalid_phone_number", "stop"],
	["invalid_amount", "stop"],
	["NO_PAYMENT_METHOD", "stop"],
	["PAYMENT_AMOUNT_EXCEEDS_LIMIT", "stop"],
]);

export const classifyRetryCode = (
	code: string | null | undefined,
): RetryClass => (code ? RETRY_CLASSES.get(code) : undefined) ?? "declined";

export const maxDunningAttempts = (config: ResolvedDunningConfig): number =>
	config.retryDelaysDays.length;

export const dunningEpisodeEnd = (
	firstFailureAt: Date,
	config: ResolvedDunningConfig,
): Date =>
	new Date(
		firstFailureAt.getTime() +
			config.retryDelaysDays.reduce((total, days) => total + days, 0) *
				MS_PER_DAY,
	);

const fnv1a32 = (value: string): number => {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index++) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
};

const timeOfDayMs = (parts: ZonedParts): number =>
	((parts.hour * 60 + parts.minute) * 60 + parts.second) * 1000 +
	parts.millisecond;

const insideWindow = (
	parts: ZonedParts,
	config: ResolvedDunningConfig,
): boolean => {
	const todMs = timeOfDayMs(parts);
	return (
		todMs >= config.retryHours.start * MS_PER_HOUR &&
		todMs < config.retryHours.end * MS_PER_HOUR
	);
};

const atWindowHour = (parts: ZonedParts, hour: number, zone: string): Date =>
	fromZonedParts(
		{ ...parts, hour, minute: 0, second: 0, millisecond: 0 },
		zone,
	);

export const snapToWindow = (
	at: Date,
	input: { zone: string; invoiceId: string; config: ResolvedDunningConfig },
): Date => {
	const { zone, invoiceId, config } = input;
	const parts = zonedParts(at, zone);
	if (insideWindow(parts, config)) {
		return at;
	}
	const dayParts =
		timeOfDayMs(parts) < config.retryHours.start * MS_PER_HOUR
			? parts
			: zonedParts(addZonedDays(at, 1, zone), zone);
	const spread = config.spreadMinutes
		? fnv1a32(invoiceId) % config.spreadMinutes
		: 0;
	const minutes = config.retryHours.start * 60 + spread;
	let day = dayParts;
	for (;;) {
		const candidate = fromZonedParts(
			{
				...day,
				hour: Math.floor(minutes / 60),
				minute: minutes % 60,
				second: 0,
				millisecond: 0,
			},
			zone,
		);
		if (candidate >= at && insideWindow(zonedParts(candidate, zone), config))
			return candidate;
		const opening = atWindowHour(day, config.retryHours.start, zone);
		if (opening >= at && insideWindow(zonedParts(opening, zone), config))
			return opening;
		day = zonedParts(addZonedDays(opening, 1, zone), zone);
	}
};

const LAST_PROMPT_MARGIN_MS = 15 * MS_PER_MINUTE;

export const MAX_DUNNING_PROMPTS_PER_DAY = 3;

export const MAX_DUNNING_REMINDER_LEAD_HOURS = 168;

export const MAX_DUNNING_REMINDER_OFFSET_DAYS = 30;

const localDayKey = (at: Date, zone: string): number => {
	const parts = zonedParts(at, zone);
	return parts.year * 10_000 + parts.month * 100 + parts.day;
};

const promptDayIsFull = (
	at: Date,
	zone: string,
	sentPrompts: readonly Date[],
): boolean => {
	const day = localDayKey(at, zone);
	return (
		sentPrompts.filter((sentAt) => localDayKey(sentAt, zone) === day).length >=
		MAX_DUNNING_PROMPTS_PER_DAY
	);
};

const nextLocalMidnight = (at: Date, zone: string): Date =>
	fromZonedParts(
		{
			...zonedParts(addZonedDays(at, 1, zone), zone),
			hour: 0,
			minute: 0,
			second: 0,
			millisecond: 0,
		},
		zone,
	);

const latestWindowInstantAtOrBefore = (
	bound: Date,
	after: Date,
	zone: string,
	config: ResolvedDunningConfig,
): Date | null => {
	let limit = bound.getTime();
	while (limit > after.getTime()) {
		const parts = zonedParts(new Date(limit), zone);
		if (parts.hour >= config.retryHours.start) {
			const lastPromptAt =
				atWindowHour(parts, config.retryHours.end, zone).getTime() -
				LAST_PROMPT_MARGIN_MS;
			const candidate = new Date(Math.min(limit, lastPromptAt));
			if (insideWindow(zonedParts(candidate, zone), config)) return candidate;
		}
		const previous = atWindowHour(parts, 0, zone).getTime() - 1;
		if (previous >= limit) return null;
		limit = previous;
	}
	return null;
};

const daysInMonth = (year: number, month: number): number =>
	new Date(Date.UTC(year, month, 0)).getUTCDate();

const inPaydayWindow = (
	day: number,
	paydayWindow: { fromDay: number; toDay: number },
): boolean =>
	paydayWindow.fromDay <= paydayWindow.toDay
		? day >= paydayWindow.fromDay && day <= paydayWindow.toDay
		: day >= paydayWindow.fromDay || day <= paydayWindow.toDay;

const nextPaydayWindowStart = (
	at: Date,
	zone: string,
	paydayWindow: { fromDay: number; toDay: number },
): Date => {
	const parts = zonedParts(at, zone);
	let day = paydayWindow.fromDay;
	const candidate = new Date(
		Date.UTC(parts.year, parts.month - 1 + (parts.day >= day ? 1 : 0), 1),
	);
	if (
		day > daysInMonth(candidate.getUTCFullYear(), candidate.getUTCMonth() + 1)
	) {
		candidate.setUTCMonth(candidate.getUTCMonth() + 1);
		if (paydayWindow.fromDay > paydayWindow.toDay) day = 1;
	}
	const year = candidate.getUTCFullYear();
	const month = candidate.getUTCMonth() + 1;
	return fromZonedParts(
		{ year, month, day, hour: 0, minute: 0, second: 0, millisecond: 0 },
		zone,
	);
};

export const deferPastFullPromptDay = (
	at: Date,
	input: {
		zone: string;
		invoiceId: string;
		config: ResolvedDunningConfig;
		sentPrompts: readonly Date[];
	},
): Date =>
	promptDayIsFull(at, input.zone, input.sentPrompts)
		? snapToWindow(nextLocalMidnight(at, input.zone), input)
		: at;

export interface PlannedRetry {
	retryClass: RetryClass;
	nextAttemptAt: Date | null;
	episodeEnd: Date;
}

export const planNextRetry = (input: {
	code: string | null | undefined;
	attempt: number;
	failedAt: Date;
	firstFailureAt: Date;
	zone: string;
	invoiceId: string;
	config: ResolvedDunningConfig;
	sentPrompts?: readonly Date[];
}): PlannedRetry => {
	const { code, attempt, failedAt, firstFailureAt, zone, invoiceId, config } =
		input;
	const sentPrompts = input.sentPrompts ?? [];
	const retryClass = classifyRetryCode(code);
	const episodeEnd = dunningEpisodeEnd(firstFailureAt, config);
	if (retryClass === "stop") {
		return {
			retryClass,
			nextAttemptAt: null,
			episodeEnd,
		};
	}
	const snap = (at: Date): Date =>
		snapToWindow(at, { zone, invoiceId, config });
	const lastPromptBound = new Date(
		episodeEnd.getTime() - LAST_PROMPT_MARGIN_MS,
	);

	let nextAttemptAt: Date;
	if (retryClass === "unreachable" || retryClass === "provider") {
		const delayMs =
			retryClass === "unreachable" ? 6 * MS_PER_HOUR : MS_PER_HOUR;
		nextAttemptAt = snap(new Date(failedAt.getTime() + delayMs));
	} else {
		const delayDays =
			config.retryDelaysDays[
				Math.min(Math.max(attempt, 1), config.retryDelaysDays.length) - 1
			]!;
		nextAttemptAt = snap(addZonedDays(failedAt, delayDays, zone));
	}

	const window = { zone, invoiceId, config, sentPrompts };
	nextAttemptAt = deferPastFullPromptDay(nextAttemptAt, window);
	if (retryClass === "funds" && config.paydayWindow) {
		let candidate = nextAttemptAt;
		while (candidate <= lastPromptBound) {
			const eligible = inPaydayWindow(
				zonedParts(candidate, zone).day,
				config.paydayWindow,
			);
			if (eligible && !promptDayIsFull(candidate, zone, sentPrompts)) {
				nextAttemptAt = candidate;
				break;
			}
			const opening = eligible
				? nextLocalMidnight(candidate, zone)
				: nextPaydayWindowStart(candidate, zone, config.paydayWindow);
			if (opening <= candidate) break;
			candidate = snap(opening);
		}
	}
	if (nextAttemptAt.getTime() > lastPromptBound.getTime()) {
		const latest = latestWindowInstantAtOrBefore(
			lastPromptBound,
			failedAt,
			zone,
			config,
		);
		if (!latest) return { retryClass, nextAttemptAt: null, episodeEnd };
		nextAttemptAt = latest;
	}
	if (
		nextAttemptAt.getTime() <= failedAt.getTime() ||
		promptDayIsFull(nextAttemptAt, zone, sentPrompts)
	) {
		return { retryClass, nextAttemptAt: null, episodeEnd };
	}
	return {
		retryClass,
		nextAttemptAt,
		episodeEnd,
	};
};

export const dunningEndAt = (episodeEnd: Date, at: Date): Date =>
	episodeEnd.getTime() > at.getTime() ? episodeEnd : at;

export const dunningReminderLeadMs = (config: ResolvedDunningConfig): number =>
	(config.emails.retryUpcoming ? config.emails.retryUpcoming.leadHours : 24) *
	MS_PER_HOUR;

export const dunningReminderAt = (input: {
	at: Date;
	startedAt: Date | null;
	lastFailureCode: string | null;
	zone: string;
	currency: string;
	invoiceId: string;
	config: ResolvedDunningConfig;
}): Date | null => {
	const { at, startedAt, lastFailureCode, zone, config } = input;
	const lead = new Date(at.getTime() - dunningReminderLeadMs(config));
	if (!currencySupportsPushPrompt(input.currency)) return lead;
	if (
		startedAt &&
		(lead <= startedAt ||
			at.getTime() >=
				Math.floor(dunningEpisodeEnd(startedAt, config).getTime() / 1000) *
					1000)
	)
		return null;
	const reminder = snapToWindow(lead, {
		zone,
		invoiceId: stripPrefix(input.invoiceId),
		config,
	});
	if (reminder >= at) return null;
	if (
		classifyRetryCode(lastFailureCode) === "funds" &&
		config.paydayWindow &&
		inPaydayWindow(zonedParts(at, zone).day, config.paydayWindow) &&
		!inPaydayWindow(zonedParts(reminder, zone).day, config.paydayWindow)
	)
		return null;
	return reminder;
};

export const plannedDunningRetries = (input: {
	attemptCount: number;
	nextPaymentAttempt: Date | null;
	dunningStartedAt: Date | null;
	zone: string;
	invoiceId: string;
	config: ResolvedDunningConfig;
	autoCharge: boolean;
}): Date[] => {
	const { attemptCount, nextPaymentAttempt, zone, config } = input;
	const maxAttempts = maxDunningAttempts(config);
	if (!input.autoCharge || !nextPaymentAttempt || attemptCount >= maxAttempts) {
		return [];
	}
	const invoiceId = stripPrefix(input.invoiceId);
	const firstFailureAt = input.dunningStartedAt ?? nextPaymentAttempt;
	const planned = [nextPaymentAttempt];
	let at = nextPaymentAttempt;
	for (let attempt = attemptCount + 1; attempt < maxAttempts; attempt++) {
		const { nextAttemptAt } = planNextRetry({
			code: null,
			attempt,
			failedAt: at,
			firstFailureAt,
			zone,
			invoiceId,
			config,
		});
		if (!nextAttemptAt || nextAttemptAt.getTime() <= at.getTime()) break;
		planned.push(nextAttemptAt);
		at = nextAttemptAt;
	}
	return planned;
};

const invalidConfig = (
	field: string,
	allowed: string,
): InvalidDunningConfigError =>
	new InvalidDunningConfigError({ field, allowed });

export const resolveDunningConfig = (
	input: SenlyOptions["dunning"],
): ResolvedDunningConfig => {
	if (!input) {
		return DEFAULT_DUNNING_CONFIG;
	}

	const retryDelaysDays =
		input.retryDelaysDays ?? DEFAULT_DUNNING_CONFIG.retryDelaysDays;
	if (
		retryDelaysDays.length < 1 ||
		retryDelaysDays.length > 8 ||
		retryDelaysDays.some(
			(days) => !Number.isInteger(days) || days < 1 || days > 30,
		)
	) {
		throw invalidConfig(
			"retryDelaysDays",
			"1 to 8 whole-day delays, each from 1 to 30",
		);
	}

	const retryHours = input.retryHours ?? DEFAULT_DUNNING_CONFIG.retryHours;
	if (
		!Number.isInteger(retryHours.start) ||
		retryHours.start < 0 ||
		retryHours.start > 24
	) {
		throw invalidConfig("retryHours.start", "whole hours from 0 to 24");
	}
	if (
		!Number.isInteger(retryHours.end) ||
		retryHours.end < 0 ||
		retryHours.end > 24
	) {
		throw invalidConfig("retryHours.end", "whole hours from 0 to 24");
	}
	if (retryHours.start >= retryHours.end) {
		throw invalidConfig(
			"retryHours.end",
			"a whole hour from 0 to 24, after retryHours.start",
		);
	}

	const spreadMinutes =
		input.spreadMinutes ?? DEFAULT_DUNNING_CONFIG.spreadMinutes;
	const maxSpreadMinutes = (retryHours.end - retryHours.start) * 60;
	if (
		!Number.isInteger(spreadMinutes) ||
		spreadMinutes < 0 ||
		spreadMinutes > maxSpreadMinutes
	) {
		throw invalidConfig(
			"spreadMinutes",
			`whole minutes from 0 to ${maxSpreadMinutes}`,
		);
	}

	const paydayWindow =
		input.paydayWindow ?? DEFAULT_DUNNING_CONFIG.paydayWindow;
	if (paydayWindow) {
		if (
			!Number.isInteger(paydayWindow.fromDay) ||
			paydayWindow.fromDay < 1 ||
			paydayWindow.fromDay > 31
		) {
			throw invalidConfig("paydayWindow.fromDay", "days from 1 to 31");
		}
		if (
			!Number.isInteger(paydayWindow.toDay) ||
			paydayWindow.toDay < 1 ||
			paydayWindow.toDay > 31
		) {
			throw invalidConfig("paydayWindow.toDay", "days from 1 to 31");
		}
	}

	const retryUpcomingInput = input.emails?.retryUpcoming;
	let retryUpcoming: false | { leadHours: number };
	if (retryUpcomingInput === false) {
		retryUpcoming = false;
	} else if (retryUpcomingInput === true || retryUpcomingInput === undefined) {
		retryUpcoming = { leadHours: 24 };
	} else {
		retryUpcoming = retryUpcomingInput;
	}
	if (
		retryUpcoming !== false &&
		(!Number.isInteger(retryUpcoming.leadHours) ||
			retryUpcoming.leadHours < 1 ||
			retryUpcoming.leadHours > MAX_DUNNING_REMINDER_LEAD_HOURS)
	) {
		throw invalidConfig(
			"emails.retryUpcoming.leadHours",
			"whole hours from 1 to 168",
		);
	}

	const offsetsDays =
		input.invoiceReminders?.offsetsDays ??
		DEFAULT_DUNNING_CONFIG.invoiceReminders.offsetsDays;
	if (
		offsetsDays.length < 1 ||
		offsetsDays.length > 10 ||
		offsetsDays.some(
			(days) =>
				!Number.isInteger(days) ||
				days < -MAX_DUNNING_REMINDER_OFFSET_DAYS ||
				days > MAX_DUNNING_REMINDER_OFFSET_DAYS,
		) ||
		offsetsDays.some(
			(days, index) => index > 0 && days <= offsetsDays[index - 1]!,
		)
	) {
		throw invalidConfig(
			"invoiceReminders.offsetsDays",
			"1 to 10 unique ascending whole days from -30 to 30",
		);
	}

	const uncollectibleAfterDays =
		input.invoiceReminders?.uncollectibleAfterDays ??
		DEFAULT_DUNNING_CONFIG.invoiceReminders.uncollectibleAfterDays;
	const lastOffsetDays = offsetsDays[offsetsDays.length - 1]!;
	if (
		!Number.isInteger(uncollectibleAfterDays) ||
		uncollectibleAfterDays <= lastOffsetDays ||
		uncollectibleAfterDays > 90
	) {
		throw invalidConfig(
			"invoiceReminders.uncollectibleAfterDays",
			`a whole number greater than ${lastOffsetDays} and at most 90`,
		);
	}

	const endAction = input.endAction ?? DEFAULT_DUNNING_CONFIG.endAction;
	if (!DUNNING_END_ACTIONS.includes(endAction)) {
		throw invalidConfig("endAction", "UNPAID, CANCEL or PAST_DUE");
	}

	return {
		retryDelaysDays,
		retryHours,
		spreadMinutes,
		paydayWindow,
		emails: {
			paymentFailed: input.emails?.paymentFailed ?? true,
			retryUpcoming,
			unpaid: input.emails?.unpaid ?? true,
		},
		invoiceReminders: { offsetsDays, uncollectibleAfterDays },
		endAction,
	};
};

type DunningOptions = NonNullable<SenlyOptions["dunning"]>;

export type DunningOverride = Omit<DunningOptions, "invoiceReminders"> & {
	invoiceReminders?: {
		offsetsDays: number[];
		uncollectibleAfterDays: number;
	};
};

const mergeDunningOverride = (
	base: ResolvedDunningConfig,
	override: DunningOverride,
): ResolvedDunningConfig =>
	resolveDunningConfig({
		retryDelaysDays: [...(override.retryDelaysDays ?? base.retryDelaysDays)],
		retryHours: override.retryHours ?? base.retryHours,
		spreadMinutes: override.spreadMinutes ?? base.spreadMinutes,
		paydayWindow:
			override.paydayWindow === undefined
				? base.paydayWindow
				: override.paydayWindow,
		emails: {
			paymentFailed:
				override.emails?.paymentFailed ?? base.emails.paymentFailed,
			retryUpcoming:
				override.emails?.retryUpcoming ?? base.emails.retryUpcoming,
			unpaid: override.emails?.unpaid ?? base.emails.unpaid,
		},
		invoiceReminders: {
			offsetsDays: [
				...(override.invoiceReminders?.offsetsDays ??
					base.invoiceReminders.offsetsDays),
			],
			uncollectibleAfterDays:
				override.invoiceReminders?.uncollectibleAfterDays ??
				base.invoiceReminders.uncollectibleAfterDays,
		},
		endAction: override.endAction ?? base.endAction,
	});

export const validateDunningOverride = (
	base: ResolvedDunningConfig,
	override: DunningOverride,
): void => {
	try {
		mergeDunningOverride(base, override);
	} catch (error) {
		if (error instanceof InvalidDunningConfigError) {
			const field = z.string().safeParse(error.context?.field);
			const allowed = z.string().safeParse(error.context?.allowed);
			if (field.success && allowed.success) {
				throw new InvalidDunningOverrideError({
					field: field.data,
					allowed: allowed.data,
				});
			}
		}
		throw error;
	}
};

/** Trade-off: a stored override that no longer fits a changed instance setting falls back to the instance setting, because a throw would stall every retry of that subscription. */
export const applyDunningOverride = (
	base: ResolvedDunningConfig,
	override: DunningOverride | null | undefined,
): ResolvedDunningConfig => {
	if (!override) return base;
	try {
		return mergeDunningOverride(base, override);
	} catch (error) {
		if (error instanceof InvalidDunningConfigError) return base;
		throw error;
	}
};
