import { EventsEnum } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import type { CoreEventInput } from "@/core/db/adapters/internal/adapter-event-types";
import type {
	EventResponse,
	SubscriptionScheduleResponse,
} from "@/core/schemas";
import type {
	InternalAdapter,
	SubscriptionScheduleTransition,
} from "@/core/types/context";

type EventMeta = { apiVersion: string; requestId: string | undefined };

/** A schedule change committed together with its `subscription_schedule.*` event. */
export type RecordedScheduleChange = {
	schedule: SubscriptionScheduleResponse;
	previous: SubscriptionScheduleResponse;
	event: EventResponse;
};

/** A due phase applied at a renewal boundary, with its event. */
export type RecordedScheduleTransition = SubscriptionScheduleTransition &
	RecordedScheduleChange;

type ScheduleEventType =
	| EventsEnum.SUBSCRIPTION_SCHEDULE_CREATED
	| EventsEnum.SUBSCRIPTION_SCHEDULE_UPDATED
	| EventsEnum.SUBSCRIPTION_SCHEDULE_COMPLETED
	| EventsEnum.SUBSCRIPTION_SCHEDULE_CANCELED;

/** The `subscription_schedule.*` event row for a schedule change. */
export const subscriptionScheduleEvent = (
	type: ScheduleEventType,
	schedule: SubscriptionScheduleResponse,
	meta: EventMeta,
	previous?: SubscriptionScheduleResponse,
): CoreEventInput => {
	const fields = {
		object_type: "subscription_schedule",
		object_id: schedule.id,
		api_version: meta.apiVersion,
		request_id: meta.requestId,
	};
	return type === EventsEnum.SUBSCRIPTION_SCHEDULE_UPDATED
		? {
				type,
				data: {
					subscription_schedule: schedule,
					previous_attributes: previous
						? {
								status: previous.status,
								phases: previous.phases,
								next_phase_at: previous.next_phase_at,
							}
						: {},
				},
				...fields,
				idempotency_key: generateEventIdempotencyKey(
					type,
					`${schedule.id}:${schedule.phases.filter((phase) => phase.applied_at !== null).length}:${schedule.status}`,
				),
			}
		: {
				type,
				data: { subscription_schedule: schedule },
				...fields,
				idempotency_key: generateEventIdempotencyKey(type, schedule.id),
			};
};

/** Trade-off: an edit leaves status and applied phases unchanged, so its key is built from the request id instead of the applied-phase count that keys a phase application. */
export const subscriptionScheduleEditedEvent = (
	schedule: SubscriptionScheduleResponse,
	previous: SubscriptionScheduleResponse,
	meta: EventMeta,
): CoreEventInput => ({
	...subscriptionScheduleEvent(
		EventsEnum.SUBSCRIPTION_SCHEDULE_UPDATED,
		schedule,
		meta,
		previous,
	),
	idempotency_key: generateEventIdempotencyKey(
		EventsEnum.SUBSCRIPTION_SCHEDULE_UPDATED,
		`${schedule.id}:edit:${meta.requestId ?? schedule.updated_at}`,
	),
});

/** Cancels the subscription's pending schedule and records its event; call inside the transaction that ends the subscription. */
export const cancelPendingSubscriptionSchedule = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string,
	meta: EventMeta,
): Promise<RecordedScheduleChange | null> => {
	const pending =
		await internalAdapter.findPendingSubscriptionSchedule(subscriptionId);
	if (!pending) return null;
	const schedule = await internalAdapter.cancelSubscriptionSchedule(pending.id);
	if (!schedule) return null;
	const event = await internalAdapter.createEvent(
		subscriptionScheduleEvent(
			EventsEnum.SUBSCRIPTION_SCHEDULE_CANCELED,
			schedule,
			meta,
		),
	);
	return { schedule, previous: pending, event };
};

/** Applies the subscription's due schedule phase at `boundary` and records its event; call inside the renewal transaction. */
export const applyDueSubscriptionSchedule = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string,
	boundary: Date,
	meta: EventMeta,
): Promise<RecordedScheduleTransition | null> => {
	const transition = await internalAdapter.applyDueSubscriptionSchedule(
		subscriptionId,
		boundary,
	);
	if (!transition) return null;
	const event = await internalAdapter.createEvent(
		subscriptionScheduleEvent(
			transition.outcome === "completed"
				? EventsEnum.SUBSCRIPTION_SCHEDULE_COMPLETED
				: EventsEnum.SUBSCRIPTION_SCHEDULE_UPDATED,
			transition.schedule,
			meta,
			transition.previous,
		),
	);
	return { ...transition, event };
};
