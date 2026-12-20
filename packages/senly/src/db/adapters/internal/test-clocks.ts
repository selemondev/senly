import { TestClockAdvancingError, TestClockNotFoundError } from "@senly/errors";
import {
	CheckoutSessionStatus,
	CollectionMethod,
	InvoiceStatus,
	PayoutStatus,
	RefundStatus,
	SubscriptionStatus,
	TestClockStatus,
} from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import {
	PAYMENT_STATUS_CHECK_DELAY_MS,
	TEST_CLOCK_EVENT_ORDER,
} from "@/core/db/adapters/internal/adapter-constants";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	createTimestampPair,
	earliestDue,
} from "@/core/db/adapters/internal/adapter-shared";
import {
	DELETABLE_TEST_CLOCK_STATUSES,
	NON_TERMINAL_PAYMENT_INTENT_STATUSES,
} from "@/core/db/adapters/internal/adapter-statuses";
import type { DueRenewal } from "@/core/db/adapters/internal/adapter-types";
import { payoutResponse } from "@/core/db/adapters/internal/payouts";
import {
	loadPriceCurrencyOptionsMap,
	refundResponse,
	subscriptionResponse,
} from "@/core/db/adapters/internal/responses/billing";
import {
	outcomeQueueOf,
	simulatedResultsOf,
	testClockResponse,
} from "@/core/db/adapters/internal/responses/test-clocks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { nextReminderCheckAt } from "@/core/payments/dunning-cadence";
import {
	conflictingRefundId,
	isRefundStatusCheckDue,
	isReversalRecheckDue,
	REFUND_STATUS_STALE_AFTER_MS,
} from "@/core/payments/refund-reversal-claim";
import { testClockRefundTransferCheckAt } from "@/core/payments/refund-transfer-clock";
import {
	isPayoutStatusCheckDue,
	PAYOUT_STATUS_STALE_AFTER_MS,
} from "@/core/payouts/send-state";
import { INCOMPLETE_SUBSCRIPTION_EXPIRY_MS } from "@/core/subscriptions/billing-period";
import { SUBSCRIPTION_CANCEL_SOURCES } from "@/core/subscriptions/lifecycle";
import {
	DEFAULT_REMINDER_LEAD_DAYS,
	findClockReminders,
	type ReminderLeadDays,
} from "@/core/subscriptions/reminders";
import {
	applyDunningOverride,
	DEFAULT_DUNNING_CONFIG,
	dunningReminderAt,
	maxDunningAttempts,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";
import { resolveBillingTimeZone } from "@/core/subscriptions/zoned-time";
import type { InternalAdapter, TestClockDueEvent } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbInvoice, DbPaymentIntent } from "@/core/types/db/schema/db";

type TestClocksMethodKeys =
	| "createTestClock"
	| "findTestClockById"
	| "listTestClocks"
	| "countTestClockCustomers"
	| "transitionTestClock"
	| "setTestClockTime"
	| "softDeleteTestClock"
	| "cancelTestClockSubscription"
	| "pushTestClockOutcomes"
	| "takeTestClockOutcome"
	| "recordSimulatedResult"
	| "findSimulatedResult"
	| "findNextTestClockEvent";

export const createTestClocksMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, TestClocksMethodKeys> => {
	const {
		adapter,
		changeTestClockJson,
		count,
		create,
		cursorPage,
		defaultBillingTimeZone,
		findAll,
		findMany,
		findOne,
		liveTestClock,
		scanDueRenewals,
		subscriptionsDunning,
		update,
		updateMany,
		withoutPausedSubscriptions,
	} = ctx;

	return {
		createTestClock: async ({ name, frozen_time }) =>
			testClockResponse(
				await create("test_clocks", {
					name,
					frozen_time,
					status: TestClockStatus.READY,
					outcome_queue: [],
					simulated_results: {},
					...createTimestampPair(),
				}),
			),

		findTestClockById: async (id) => {
			const result = await findOne("test_clocks", liveTestClock(id));
			return result ? testClockResponse(result) : null;
		},

		listTestClocks: async ({ limit, starting_after, ending_before }) => {
			const { rows, hasMore } = await cursorPage(
				"test_clocks",
				[{ field: "deleted_at", value: null }],
				{ limit, startingAfter: starting_after, endingBefore: ending_before },
			);
			return { data: rows.map(testClockResponse), has_more: hasMore };
		},

		countTestClockCustomers: (id) =>
			count("customers", [
				{ field: "test_clock_id", value: id },
				{ field: "deleted", value: false },
			]),

		transitionTestClock: async (id, from, patch) => {
			const result = await update(
				"test_clocks",
				[
					...liveTestClock(id),
					{ field: "status", value: from, operator: "in" },
				],
				{
					status: patch.status,
					updated_at: realClock.now(),
					...(patch.advance_target !== undefined && {
						advance_target: patch.advance_target,
					}),
					...(patch.failure !== undefined && { failure: patch.failure }),
					...(patch.frozen_time !== undefined && {
						frozen_time: patch.frozen_time,
					}),
				},
			);
			return result ? testClockResponse(result) : null;
		},

		setTestClockTime: async (id, frozenTime) => {
			const result = await update("test_clocks", liveTestClock(id), {
				frozen_time: frozenTime,
				updated_at: realClock.now(),
			});
			if (!result) {
				throw new TestClockNotFoundError(
					addPrefix("test_clocks", stripPrefix(id)),
				);
			}
		},

		softDeleteTestClock: async (id) =>
			runWithTransaction(adapter, async () => {
				const deletedAt = realClock.now();
				const deleted = await update(
					"test_clocks",
					[
						...liveTestClock(id),
						{
							field: "status",
							value: DELETABLE_TEST_CLOCK_STATUSES,
							operator: "in",
						},
					],
					{ deleted_at: deletedAt },
				);
				if (!deleted) {
					const current = await findOne("test_clocks", liveTestClock(id));
					if (!current) return false;
					const clock = testClockResponse(current);
					throw new TestClockAdvancingError({
						testClockId: clock.id,
						// SAFETY: the table's check constraint requires advance_target while ADVANCING.
						advanceTarget: clock.advance_target as number,
					});
				}
				await updateMany(
					"customers",
					[
						{ field: "test_clock_id", value: id },
						{ field: "deleted", value: false },
					],
					{ deleted: true, deleted_at: deletedAt },
				);
				return true;
			}),

		cancelTestClockSubscription: async (subscriptionId, endedAt) => {
			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "status",
						value: SUBSCRIPTION_CANCEL_SOURCES,
						operator: "in",
					},
				],
				{
					status: SubscriptionStatus.CANCELED,
					canceled_at: endedAt,
					ended_at: endedAt,
				},
			);
			if (!result) return null;
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: result.id },
				{ field: "ended_at", value: null },
			]);
			const prices =
				items.length > 0
					? await findMany("prices", [
							{
								field: "id",
								operator: "in",
								value: items.map((item) => item.price_id),
							},
						])
					: [];
			const priceOptions = await loadPriceCurrencyOptionsMap(
				findMany,
				prices.map((p) => p.id),
			);
			return subscriptionResponse(
				result,
				items,
				prices,
				undefined,
				priceOptions,
			);
		},

		pushTestClockOutcomes: (id, outcomes) =>
			changeTestClockJson(id, (clock) => {
				const outcome_queue = [...outcomeQueueOf(clock), ...outcomes];
				return {
					patch: { outcome_queue },
					result: testClockResponse({ ...clock, outcome_queue }),
				};
			}),

		takeTestClockOutcome: (id, kind, network) =>
			changeTestClockJson(id, (clock) => {
				const queue = outcomeQueueOf(clock);
				const index = queue.findIndex(
					(entry) =>
						entry.kind === kind &&
						(network === undefined || entry.network === network),
				);
				if (index === -1) return { result: null };
				return {
					patch: { outcome_queue: queue.toSpliced(index, 1) },
					result: queue[index]!.outcome,
				};
			}),

		recordSimulatedResult: async (
			id,
			providerTransactionId,
			outcome,
			pushedAt,
		) => {
			await changeTestClockJson(id, (clock) => ({
				patch: {
					simulated_results: {
						...simulatedResultsOf(clock),
						[providerTransactionId]: {
							outcome,
							pushed_at: Math.floor(pushedAt.getTime() / 1000),
						},
					},
				},
				result: undefined,
			}));
		},

		findSimulatedResult: async (id, providerTransactionId) => {
			const clock = await findOne("test_clocks", liveTestClock(id));
			const results = simulatedResultsOf(clock);
			return results[providerTransactionId]?.outcome ?? null;
		},

		findNextTestClockEvent: async (
			testClockId,
			notAfter,
			skip = [],
			dunning = DEFAULT_DUNNING_CONFIG,
			leads: ReminderLeadDays = DEFAULT_REMINDER_LEAD_DAYS,
		) => {
			const onClock: Where = { field: "test_clock_id", value: testClockId };
			const isSkipped = (
				type: TestClockDueEvent["type"],
				id: string,
				at: Date | null,
			) =>
				at !== null &&
				skip.some(
					(entry) =>
						entry.type === type &&
						stripPrefix(entry.id) === id &&
						entry.at.getTime() === at.getTime(),
				);
			const limitFor = (type: TestClockDueEvent["type"]) =>
				1 + skip.filter((entry) => entry.type === type).length;
			const firstDue = async (
				type: "trial_end" | "resume" | "checkout_expiry",
				model: "subscriptions" | "checkout_sessions",
				status: string,
				field: "trial_end" | "resumes_at" | "expires_at",
			) =>
				(
					await findMany(
						model,
						[
							onClock,
							Array.isArray(status)
								? { field: "status", value: status, operator: "in" }
								: { field: "status", value: status },
							{ field, value: notAfter, operator: "lte" },
						],
						{ sortBy: { field, direction: "asc" }, limit: limitFor(type) },
					)
				).find((row) => !isSkipped(type, row.id, row[field]));
			const candidates: TestClockDueEvent[] = [];

			const unskipped = (due: DueRenewal[]) =>
				due.filter(({ id, at }) => !isSkipped("renewal", id, at));
			await Promise.all([
				(async () => {
					const renewal = earliestDue(
						unskipped(
							await scanDueRenewals(
								[onClock],
								notAfter,
								(due, lastPeriodEnd) => {
									const best = earliestDue(unskipped(due), notAfter);
									return best !== null && lastPeriodEnd > best.at;
								},
							),
						),
						notAfter,
					);
					if (renewal) {
						candidates.push({
							type: "renewal",
							at: renewal.at,
							subscription_id: addPrefix("subscriptions", renewal.id),
							period_end: new Date(
								Math.floor(renewal.periodEnd.getTime() / 1000) * 1000,
							).toISOString(),
						});
					}
				})(),
				(async () => {
					const trial = await firstDue(
						"trial_end",
						"subscriptions",
						SubscriptionStatus.TRIALING,
						"trial_end",
					);
					if (trial) {
						candidates.push({
							type: "trial_end",
							at: trial.trial_end,
							subscription_id: addPrefix("subscriptions", trial.id),
						});
					}
				})(),
				(async () => {
					const resume = await firstDue(
						"resume",
						"subscriptions",
						SubscriptionStatus.PAUSED,
						"resumes_at",
					);
					if (resume) {
						candidates.push({
							type: "resume",
							at: resume.resumes_at,
							subscription_id: addPrefix("subscriptions", resume.id),
						});
					}
				})(),
				(async () => {
					const incomplete = (
						await findMany(
							"subscriptions",
							[
								onClock,
								{ field: "status", value: SubscriptionStatus.INCOMPLETE },
								{
									field: "current_period_start",
									value: new Date(
										notAfter.getTime() - INCOMPLETE_SUBSCRIPTION_EXPIRY_MS,
									),
									operator: "lte",
								},
							],
							{
								sortBy: { field: "current_period_start", direction: "asc" },
								limit: limitFor("incomplete_expiry"),
							},
						)
					)
						.map((row) => ({
							id: row.id,
							at: new Date(
								row.current_period_start.getTime() +
									INCOMPLETE_SUBSCRIPTION_EXPIRY_MS,
							),
						}))
						.find(({ id, at }) => !isSkipped("incomplete_expiry", id, at));
					if (incomplete) {
						candidates.push({
							type: "incomplete_expiry",
							at: incomplete.at,
							subscription_id: addPrefix("subscriptions", incomplete.id),
						});
					}
				})(),
				(async () => {
					const subscriptionReminder = earliestDue(
						(
							await findClockReminders(
								{ findMany, findOne },
								leads,
								testClockId,
								notAfter,
								() => limitFor("reminder"),
							)
						)
							.filter(({ id, at }) => !isSkipped("reminder", id, at))
							.map((due) => ({ row: due, id: due.id, at: due.at })),
						notAfter,
					);
					if (subscriptionReminder) {
						candidates.push({
							type: "reminder",
							at: subscriptionReminder.at,
							subscription_id: addPrefix(
								"subscriptions",
								subscriptionReminder.id,
							),
							kind: subscriptionReminder.row.kind,
							period_end: subscriptionReminder.row.period_end.toISOString(),
						});
					}
				})(),
				(async () => {
					const pastDue = await findMany("subscriptions", [
						onClock,
						{ field: "status", value: SubscriptionStatus.PAST_DUE },
					]);
					if (pastDue.length) {
						const retry = (
							await findMany(
								"invoices",
								[
									{
										field: "subscription_id",
										value: pastDue.map((subscription) => subscription.id),
										operator: "in",
									},
									{ field: "status", value: InvoiceStatus.OPEN },
									{ field: "due_date", value: null },
									{ field: "amount_due", value: 0, operator: "gt" },
									{
										field: "next_payment_attempt",
										value: notAfter,
										operator: "lte",
									},
								],
								{
									sortBy: { field: "next_payment_attempt", direction: "asc" },
									limit: limitFor("dunning"),
								},
							)
						).find(
							(row) => !isSkipped("dunning", row.id, row.next_payment_attempt),
						);
						if (retry) {
							candidates.push({
								type: "dunning",
								at: retry.next_payment_attempt,
								subscription_id: addPrefix(
									"subscriptions",
									retry.subscription_id,
								),
								invoice_id: addPrefix("invoices", retry.id),
								attempt: retry.attempt_count + 1,
							});
						}
						const pastDueDunning = await subscriptionsDunning(pastDue);
						const zones = new Map(
							pastDue.map((sub) => [sub.id, sub.billing_time_zone]),
						);
						const pastDueConfigs = new Map(
							pastDue.map((subscription) => [
								subscription.id,
								applyDunningOverride(
									dunning,
									pastDueDunning.get(subscription.id) ?? null,
								),
							]),
						);
						const configOf = (subscriptionId: string | null) =>
							(subscriptionId
								? pastDueConfigs.get(subscriptionId)
								: undefined) ?? dunning;
						const reminder = earliestDue(
							(
								await findMany("invoices", [
									{
										field: "subscription_id",
										value: pastDue.map((subscription) => subscription.id),
										operator: "in",
									},
									{ field: "status", value: InvoiceStatus.OPEN },
									{ field: "due_date", value: null },
									{ field: "amount_due", value: 0, operator: "gt" },
									{
										field: "next_payment_attempt",
										value: null,
										operator: "ne",
									},
								])
							)
								.filter(
									(row) =>
										row.attempt_count <
											maxDunningAttempts(configOf(row.subscription_id)) &&
										row.dunning_reminded_attempt !== row.attempt_count + 1,
								)
								.map((row) => ({
									row,
									id: row.id,
									at: row.next_payment_attempt
										? dunningReminderAt({
												at: row.next_payment_attempt,
												invoiceId: row.id,
												currency: row.currency,
												zone: resolveBillingTimeZone({
													customerTimeZone: zones.get(
														row.subscription_id ?? "",
													),
													defaultTimeZone: defaultBillingTimeZone,
												}),
												config: configOf(row.subscription_id),
												startedAt: row.dunning_started_at,
												lastFailureCode: row.last_failure_code,
											})
										: null,
								}))
								.filter(({ id, at }) => !isSkipped("dunning_reminder", id, at)),
							notAfter,
						);
						if (reminder?.row.subscription_id) {
							candidates.push({
								type: "dunning_reminder",
								at: reminder.at,
								subscription_id: addPrefix(
									"subscriptions",
									reminder.row.subscription_id,
								),
								invoice_id: addPrefix("invoices", reminder.row.id),
								attempt: reminder.row.attempt_count + 1,
							});
						}
					}
				})(),
				(async () => {
					const drafts = await withoutPausedSubscriptions(
						await findMany("invoices", [
							onClock,
							{ field: "status", value: InvoiceStatus.DRAFT },
							{ field: "auto_advance", value: true },
						]),
					);
					const finalize = earliestDue(
						drafts
							.map((row) => {
								const times = [row.next_payment_attempt, row.period_end].filter(
									(time): time is Date => time !== null,
								);
								return {
									row,
									id: row.id,
									at: times.length
										? new Date(Math.min(...times.map((time) => time.getTime())))
										: null,
								};
							})
							.filter(({ id, at }) => !isSkipped("invoice_finalize", id, at)),
						notAfter,
					);
					if (finalize) {
						candidates.push({
							type: "invoice_finalize",
							at: finalize.at,
							invoice_id: addPrefix("invoices", finalize.row.id),
						});
					}
				})(),
				(async () => {
					const sendInvoices = await withoutPausedSubscriptions(
						await findMany("invoices", [
							onClock,
							{ field: "status", value: InvoiceStatus.OPEN },
							{
								field: "collection_method",
								value: CollectionMethod.SEND_INVOICE,
							},
						]),
					);
					const needsFirstReminder = sendInvoices.filter(
						(row) =>
							row.due_date &&
							!(row.attempt_count > 0 && row.next_payment_attempt),
					);
					const reminderSubscriptionIds = [
						...new Set(
							needsFirstReminder.flatMap((row) =>
								row.subscription_id ? [row.subscription_id] : [],
							),
						),
					];
					const reminderSubscriptions = new Map(
						(reminderSubscriptionIds.length
							? await findMany(
									"subscriptions",
									[
										{
											field: "id",
											value: reminderSubscriptionIds,
											operator: "in",
										},
									],
									{ limit: reminderSubscriptionIds.length },
								)
							: []
						).map((subscription) => [subscription.id, subscription]),
					);
					const reminderCustomerIds = [
						...new Set(
							needsFirstReminder
								.filter(
									(row) =>
										!row.subscription_id ||
										!reminderSubscriptions.has(row.subscription_id),
								)
								.map((row) => row.customer_id),
						),
					];
					const reminderCustomers = new Map(
						(reminderCustomerIds.length
							? await findMany(
									"customers",
									[{ field: "id", value: reminderCustomerIds, operator: "in" }],
									{ limit: reminderCustomerIds.length },
								)
							: []
						).map((customer) => [customer.id, customer]),
					);
					const reminderDunning = await subscriptionsDunning([
						...reminderSubscriptions.values(),
					]);
					const firstReminderAt = (row: DbInvoice, dueDate: Date) => {
						const subscription = row.subscription_id
							? reminderSubscriptions.get(row.subscription_id)
							: undefined;
						const customer = subscription
							? undefined
							: reminderCustomers.get(row.customer_id);
						const config = applyDunningOverride(
							dunning,
							subscription
								? (reminderDunning.get(subscription.id) ?? null)
								: null,
						);
						const schedule = {
							dueDate: Math.floor(dueDate.getTime() / 1000),
							attemptCount: 0,
							offsetsDays: config.invoiceReminders.offsetsDays,
							uncollectibleAfterDays:
								config.invoiceReminders.uncollectibleAfterDays,
						};
						// Snapping to a retry window can only delay the first reminder.
						if (nextReminderCheckAt(schedule) * 1000 > notAfter.getTime())
							return null;
						const zone = resolveBillingTimeZone({
							customerTimeZone:
								subscription?.billing_time_zone ?? customer?.time_zone,
							defaultTimeZone: defaultBillingTimeZone,
						});
						const at = nextReminderCheckAt({
							...schedule,
							snapStage: (stageAt) =>
								Math.floor(
									snapToWindow(new Date(stageAt * 1000), {
										zone,
										invoiceId: row.id,
										config,
									}).getTime() / 1000,
								),
						});
						return new Date(at * 1000);
					};
					const reminder = earliestDue(
						sendInvoices
							.map((row) => ({
								row,
								id: row.id,
								at: !row.due_date
									? null
									: row.attempt_count > 0 && row.next_payment_attempt
										? row.next_payment_attempt
										: firstReminderAt(row, row.due_date),
							}))
							.filter(({ id, at }) => !isSkipped("invoice_reminder", id, at)),
						notAfter,
					);
					if (reminder) {
						candidates.push({
							type: "invoice_reminder",
							at: reminder.at,
							invoice_id: addPrefix("invoices", reminder.row.id),
						});
					}
				})(),
				(async () => {
					const checkout = await firstDue(
						"checkout_expiry",
						"checkout_sessions",
						CheckoutSessionStatus.OPEN,
						"expires_at",
					);
					if (checkout) {
						candidates.push({
							type: "checkout_expiry",
							at: checkout.expires_at,
							checkout_session_id: addPrefix("checkout_sessions", checkout.id),
						});
					}
				})(),
				(async () => {
					const creditExpiry = (
						await findMany(
							"customer_meter_credit_remainders",
							[
								onClock,
								{ field: "expiry_due_at", value: notAfter, operator: "lte" },
							],
							{
								sortBy: { field: "expiry_due_at", direction: "asc" },
								limit: limitFor("meter_credit_expiry"),
							},
						)
					).find(
						(row) =>
							!isSkipped(
								"meter_credit_expiry",
								row.customer_meter_credit_id,
								row.expiry_due_at,
							),
					);
					if (creditExpiry?.expiry_due_at) {
						candidates.push({
							type: "meter_credit_expiry",
							at: creditExpiry.expiry_due_at,
							credit_id: addPrefix(
								"customer_meter_credits",
								creditExpiry.customer_meter_credit_id,
							),
						});
					}
				})(),
				(async () => {
					const clock = await findOne("test_clocks", [
						{ field: "id", value: testClockId },
					]);
					const simulated = simulatedResultsOf(clock);
					const checkAt = (providerTransactionId: string | null) => {
						const pushedAt = providerTransactionId
							? simulated[providerTransactionId]?.pushed_at
							: undefined;
						return pushedAt === undefined
							? null
							: new Date(pushedAt * 1000 + PAYMENT_STATUS_CHECK_DELAY_MS);
					};
					const pushed = Object.keys(simulated).filter(
						(providerTransactionId) => {
							const at = checkAt(providerTransactionId);
							return at !== null && at.getTime() <= notAfter.getTime();
						},
					);
					if (pushed.length) {
						const CHUNK = 500;
						const intentIdSet = new Set<string>();
						for (let offset = 0; offset < pushed.length; offset += CHUNK) {
							const chunk = pushed.slice(offset, offset + CHUNK);
							const matched = await findAll("payment_attempts", [
								{
									field: "provider_reference",
									value: chunk,
									operator: "in",
								},
							]);
							for (const attempt of matched) {
								intentIdSet.add(attempt.payment_intent_id);
							}
						}
						const intentIds = [...intentIdSet];
						const intents: DbPaymentIntent[] = [];
						for (let offset = 0; offset < intentIds.length; offset += CHUNK) {
							const chunk = intentIds.slice(offset, offset + CHUNK);
							intents.push(
								...(await findMany(
									"payment_intents",
									[
										onClock,
										{ field: "id", value: chunk, operator: "in" },
										{
											field: "status",
											value: NON_TERMINAL_PAYMENT_INTENT_STATUSES,
											operator: "in",
										},
									],
									{ limit: chunk.length },
								)),
							);
						}
						const latestAttemptIds = [
							...new Set(
								intents.flatMap((row) =>
									row.latest_attempt_id === null ? [] : [row.latest_attempt_id],
								),
							),
						];
						const refByIntent = new Map<string, string>();
						for (
							let offset = 0;
							offset < latestAttemptIds.length;
							offset += CHUNK
						) {
							const chunk = latestAttemptIds.slice(offset, offset + CHUNK);
							const latestAttempts = await findMany(
								"payment_attempts",
								[{ field: "id", value: chunk, operator: "in" }],
								{ limit: chunk.length },
							);
							for (const attempt of latestAttempts) {
								if (attempt.provider_reference) {
									refByIntent.set(
										attempt.payment_intent_id,
										attempt.provider_reference,
									);
								}
							}
						}
						const statusCheck = earliestDue(
							intents.flatMap((row) => {
								const at = checkAt(refByIntent.get(row.id) ?? null);
								return isSkipped("payment_status_check", row.id, at)
									? []
									: [{ row, id: row.id, at }];
							}),
							notAfter,
						);
						if (statusCheck) {
							candidates.push({
								type: "payment_status_check",
								at: statusCheck.at,
								payment_intent_id: addPrefix(
									"payment_intents",
									statusCheck.row.id,
								),
							});
						}
					}

					const processingRefunds = (
						await findMany("refunds", [
							onClock,
							{ field: "status", value: RefundStatus.PROCESSING },
						])
					).map((row) => refundResponse(row));
					const refundCheck = earliestDue(
						processingRefunds.flatMap((refund) => {
							const pushedAt =
								isRefundStatusCheckDue(refund) && refund.provider_reference
									? simulated[refund.provider_reference]?.pushed_at
									: undefined;
							if (pushedAt === undefined) return [];
							const id = stripPrefix(refund.id);
							const at = new Date(
								pushedAt * 1000 + REFUND_STATUS_STALE_AFTER_MS,
							);
							return isSkipped("refund_status_check", id, at)
								? []
								: [{ row: refund, id, at }];
						}),
						notAfter,
					);
					if (refundCheck) {
						candidates.push({
							type: "refund_status_check",
							at: refundCheck.at,
							refund_id: refundCheck.row.id,
						});
					}

					const transferCheck = earliestDue(
						(
							await findMany("refunds", [
								onClock,
								{ field: "status", value: RefundStatus.PROCESSING },
								{ field: "transfer_status", value: "checking" },
							])
						).flatMap((row) => {
							const at = testClockRefundTransferCheckAt(
								{
									not_found_since: row.transfer_not_found_since ?? null,
									checked_at: row.transfer_checked_at ?? null,
								},
								row.created_at,
							);
							return isSkipped("refund_transfer_check", row.id, at)
								? []
								: [{ row, id: row.id, at }];
						}),
						notAfter,
					);
					if (transferCheck) {
						candidates.push({
							type: "refund_transfer_check",
							at: transferCheck.at,
							refund_id: addPrefix("refunds", transferCheck.row.id),
						});
					}

					const flaggedRefunds = processingRefunds.flatMap((refund) => {
						const claimantId = conflictingRefundId(refund);
						return claimantId ? [{ refund, claimantId }] : [];
					});
					if (flaggedRefunds.length) {
						const claimants = new Map(
							(
								await findMany("refunds", [
									{
										field: "id",
										value: flaggedRefunds.map(({ claimantId }) =>
											stripPrefix(claimantId),
										),
										operator: "in",
									},
								])
							).map((row) => [addPrefix("refunds", row.id), row]),
						);
						const recheck = earliestDue(
							flaggedRefunds.flatMap(({ refund, claimantId }) => {
								const claimant = claimants.get(claimantId);
								if (
									!claimant ||
									!isReversalRecheckDue(refund, refundResponse(claimant))
								) {
									return [];
								}
								const id = stripPrefix(refund.id);
								const at = claimant.canceled_at ?? claimant.failed_at;
								return isSkipped("refund_recheck", id, at)
									? []
									: [{ row: refund, id, at }];
							}),
							notAfter,
						);
						if (recheck) {
							candidates.push({
								type: "refund_recheck",
								at: recheck.at,
								refund_id: recheck.row.id,
							});
						}
					}

					const processingPayouts = (
						await findMany("payouts", [
							onClock,
							{ field: "status", value: PayoutStatus.PROCESSING },
						])
					).map((row) => payoutResponse(row));
					const payoutCheck = earliestDue(
						processingPayouts.flatMap((payout) => {
							const pushedAt = isPayoutStatusCheckDue(payout)
								? simulated[payout.originator_conversation_id]?.pushed_at
								: undefined;
							if (pushedAt === undefined) return [];
							const id = stripPrefix(payout.id);
							const at = new Date(
								pushedAt * 1000 + PAYOUT_STATUS_STALE_AFTER_MS,
							);
							return isSkipped("payout_status_check", id, at)
								? []
								: [{ row: payout, id, at }];
						}),
						notAfter,
					);
					if (payoutCheck) {
						candidates.push({
							type: "payout_status_check",
							at: payoutCheck.at,
							payout_id: payoutCheck.row.id,
						});
					}
				})(),
			]);

			candidates.sort(
				(a, b) =>
					a.at.getTime() - b.at.getTime() ||
					TEST_CLOCK_EVENT_ORDER.indexOf(a.type) -
						TEST_CLOCK_EVENT_ORDER.indexOf(b.type),
			);
			return candidates[0] ?? null;
		},
	};
};
