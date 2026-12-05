import type { MeterEvent, MeterEventSink } from "../src/index";

type Failure = { status?: number; when: (event: MeterEvent) => boolean };

export const fakeBilling = () => {
	const recorded = new Map<string, MeterEvent>();
	const calls: MeterEvent[][] = [];
	const failures: Failure[] = [];
	const billing: MeterEventSink = {
		meterEvents: {
			batch: async ({ events }) => {
				calls.push(events);
				for (const event of events) {
					const failure = failures.find((item) => item.when(event));
					if (failure) {
						throw Object.assign(new Error("refused"), {
							statusCode: failure.status,
						});
					}
					const key = JSON.stringify([
						event.external_customer_id,
						event.event_name,
						event.idempotency_key,
					]);
					const stored = recorded.get(key);
					if (!stored) {
						recorded.set(key, event);
					} else if (
						JSON.stringify([stored.properties, stored.timestamp]) !==
						JSON.stringify([event.properties, event.timestamp])
					) {
						throw Object.assign(new Error("IDEMPOTENCY_KEY_REUSE"), {
							statusCode: 422,
						});
					}
				}
				return { data: events };
			},
		},
	};
	const events = () => [...recorded.values()];
	return {
		billing,
		calls,
		events,
		fail: (failure: Failure) => failures.push(failure),
		heal: () => failures.splice(0),
		total: (property: string) =>
			events().reduce(
				(sum, event) => sum + Number(event.properties[property]),
				0,
			),
	};
};
