import { InvalidReminderLeadConfigError } from "@senly/errors";
import {
	CollectionMethod,
	SubscriptionStatus,
	TrialMissingPaymentMethod,
} from "@senly/shared";
import * as z from "zod";

import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix } from "@/core/db/utils";
import type { Where } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type ReminderKind = "trial" | "renewal";

export interface ReminderLeadDays {
	trialWillEndDays: number;
	upcomingRenewalDays: number | false;
}

export const DEFAULT_REMINDER_LEAD_DAYS: ReminderLeadDays = {
	trialWillEndDays: 3,
	upcomingRenewalDays: 3,
};

const MIN_LEAD_DAYS = 0.5;
const MAX_LEAD_DAYS = 30;

const leadDaysSchema = z
	.number()
	.finite()
	.min(MIN_LEAD_DAYS)
	.max(MAX_LEAD_DAYS);

const validLead = (value: unknown): boolean =>
	leadDaysSchema.safeParse(value).success;

export const validateReminderLeadDays = (
	input: SenlyOptions["subscriptions"],
): void => {
	if (
		input?.trialWillEndDays !== undefined &&
		!validLead(input.trialWillEndDays)
	) {
		throw new InvalidReminderLeadConfigError({
			field: "trialWillEndDays",
			allowed: "a number of days from 0.5 to 30",
		});
	}
	if (
		input?.upcomingRenewalDays !== undefined &&
		input.upcomingRenewalDays !== false &&
		!validLead(input.upcomingRenewalDays)
	) {
		throw new InvalidReminderLeadConfigError({
			field: "upcomingRenewalDays",
			allowed: "a number of days from 0.5 to 30, or false to turn it off",
		});
	}
};

export const resolveReminderLeadDays = (
	options: Pick<SenlyOptions, "subscriptions">,
): ReminderLeadDays => ({
	trialWillEndDays:
		options.subscriptions?.trialWillEndDays ??
		DEFAULT_REMINDER_LEAD_DAYS.trialWillEndDays,
	upcomingRenewalDays:
		options.subscriptions?.upcomingRenewalDays ??
		DEFAULT_REMINDER_LEAD_DAYS.upcomingRenewalDays,
});

const REMINDERS = {
	trial: {
		periodField: "trial_end",
		sentField: "trial_reminder_sent_for",
		filters: [{ field: "status", value: SubscriptionStatus.TRIALING }],
	},
	renewal: {
		periodField: "current_period_end",
		sentField: "renewal_reminder_sent_for",
		filters: [
			{ field: "status", value: SubscriptionStatus.ACTIVE },
			{
				field: "collection_method",
				value: CollectionMethod.CHARGE_AUTOMATICALLY,
			},
			{ field: "cancel_at_period_end", value: false },
		],
	},
} as const satisfies Record<
	ReminderKind,
	{
		periodField: "trial_end" | "current_period_end";
		sentField: "trial_reminder_sent_for" | "renewal_reminder_sent_for";
		filters: Where[];
	}
>;

export type DueReminder = {
	kind: ReminderKind;
	id: string;
	period_end: Date;
	at: Date;
};

const leadDays = (kind: ReminderKind, leads: ReminderLeadDays) =>
	kind === "trial" ? leads.trialWillEndDays : leads.upcomingRenewalDays;

const remindersInWindow = async (
	ops: Pick<AdapterOperations, "findMany">,
	kind: ReminderKind,
	scope: Where,
	from: Date,
	until: Date,
	lead: number,
	limit: number,
): Promise<DueReminder[]> => {
	const { periodField, sentField, filters } = REMINDERS[kind];
	const rows = await ops.findMany(
		"subscriptions",
		[
			scope,
			...filters,
			{ field: periodField, value: from, operator: "gt" },
			{
				field: periodField,
				value: new Date(until.getTime() + lead * MS_PER_DAY),
				operator: "lte",
			},
			{ field: sentField, value: null, connector: "OR" },
			{ field: sentField, value: from, operator: "lte", connector: "OR" },
		],
		{ limit, sortBy: { field: periodField, direction: "asc" } },
	);
	return rows.flatMap((row) => {
		const periodEnd = row[periodField];
		if (!periodEnd) return [];
		if (
			kind === "renewal" &&
			row.cancel_at &&
			row.cancel_at.getTime() <= periodEnd.getTime()
		) {
			return [];
		}
		return [
			{
				kind,
				id: row.id,
				period_end: periodEnd,
				at: new Date(
					Math.max(periodEnd.getTime() - lead * MS_PER_DAY, from.getTime()),
				),
			},
		];
	});
};

export const findDueReminders = async (
	ops: Pick<AdapterOperations, "findMany">,
	leads: ReminderLeadDays,
	at: Date,
	limit: number,
): Promise<Array<DueReminder & { subscription_id: string }>> => {
	const due: DueReminder[] = [];
	for (const kind of ["trial", "renewal"] as const) {
		const lead = leadDays(kind, leads);
		if (lead === false || due.length >= limit) continue;
		due.push(
			...(await remindersInWindow(
				ops,
				kind,
				{ field: "test_clock_id", value: null },
				at,
				at,
				lead,
				limit - due.length,
			)),
		);
	}
	return due.map((reminder) => ({
		...reminder,
		subscription_id: addPrefix("subscriptions", reminder.id),
	}));
};

export const findClockReminders = async (
	ops: Pick<AdapterOperations, "findMany" | "findOne">,
	leads: ReminderLeadDays,
	testClockId: string,
	notAfter: Date,
	limit: (kind: ReminderKind) => number,
): Promise<DueReminder[]> => {
	const clock = await ops.findOne("test_clocks", [
		{ field: "id", value: testClockId },
	]);
	const frozenAt = clock?.frozen_time ?? notAfter;
	const due: DueReminder[] = [];
	for (const kind of ["trial", "renewal"] as const) {
		const lead = leadDays(kind, leads);
		if (lead === false) continue;
		due.push(
			...(await remindersInWindow(
				ops,
				kind,
				{ field: "test_clock_id", value: testClockId },
				frozenAt,
				notAfter,
				lead,
				limit(kind),
			)),
		);
	}
	return due;
};

export const reminderIsCurrent = (
	kind: ReminderKind,
	subscription: {
		status: string;
		trial_end: number | null;
		current_period_end: number;
		collection_method: string;
		cancel_at_period_end: boolean;
		cancel_at: number | null;
	},
	periodEndUnix: number,
): boolean =>
	kind === "trial"
		? subscription.status === SubscriptionStatus.TRIALING &&
			subscription.trial_end === periodEndUnix
		: subscription.status === SubscriptionStatus.ACTIVE &&
			subscription.collection_method ===
				CollectionMethod.CHARGE_AUTOMATICALLY &&
			!subscription.cancel_at_period_end &&
			(subscription.cancel_at === null ||
				subscription.cancel_at > periodEndUnix) &&
			subscription.current_period_end === periodEndUnix;

export const trialCancelsAtEnd = (
	subscription: {
		cancel_at_period_end: boolean;
		collection_method: string;
		payment_method_id: string | null;
		trial_settings: { end_behavior: { missing_payment_method: string } };
	},
	customerHasDefaultPaymentMethod: boolean,
): boolean =>
	subscription.cancel_at_period_end ||
	(subscription.trial_settings.end_behavior.missing_payment_method ===
		TrialMissingPaymentMethod.CANCEL &&
		subscription.collection_method === CollectionMethod.CHARGE_AUTOMATICALLY &&
		!subscription.payment_method_id &&
		!customerHasDefaultPaymentMethod);

export const claimReminder = async (
	ops: Pick<AdapterOperations, "update">,
	kind: ReminderKind,
	subscriptionId: string,
	periodEnd: Date,
): Promise<boolean> => {
	const { periodField, sentField, filters } = REMINDERS[kind];
	return (
		(await ops.update(
			"subscriptions",
			[
				{ field: "id", value: subscriptionId },
				...filters,
				{ field: periodField, value: periodEnd },
				{ field: sentField, value: null, connector: "OR" },
				{
					field: sentField,
					value: periodEnd,
					operator: "ne",
					connector: "OR",
				},
			],
			{ [sentField]: periodEnd },
		)) !== null
	);
};
