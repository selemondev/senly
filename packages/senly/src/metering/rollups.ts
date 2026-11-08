import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type {
	DbMeter,
	DbMeterUsageRollup,
	DbUsageEvent,
} from "@/core/types/db/schema/db";
import type { SenlyOptions } from "@/core/types/init";

export const ROLLUP_BUCKET_MS = 60 * 60 * 1000;

const PAGE_SIZE = 1000;

export type RollupOperations = Pick<
	AdapterOperations,
	"create" | "findMany" | "update" | "removeMany"
>;

export interface UsageWindow {
	start: Date;
	end: Date;
}

interface LastValue {
	timestamp: Date;
	id: string;
	value: bigint;
}

interface UsagePartial {
	eventCount: bigint;
	valueCount: bigint;
	sum: bigint;
	min: bigint | null;
	max: bigint | null;
	last: LastValue | null;
	unique: Set<string> | null;
}

// STRUCTURAL: compares two arbitrary stored JSON values for containment.
export const isJsonSubset = (expected: unknown, actual: unknown): boolean => {
	if (
		expected === null ||
		typeof expected !== "object" ||
		Array.isArray(expected)
	) {
		return Object.is(expected, actual);
	}
	if (actual === null || typeof actual !== "object" || Array.isArray(actual)) {
		return false;
	}
	return Object.entries(expected).every(([key, value]) =>
		isJsonSubset(value, (actual as Record<string, unknown>)[key]),
	);
};

// STRUCTURAL: walks a dotted path through arbitrary event properties.
const readMeterPath = (properties: unknown, property: string): unknown => {
	let value: unknown = properties;
	for (const segment of property.split(".")) {
		if (value === null || typeof value !== "object" || Array.isArray(value)) {
			return undefined;
		}
		value = (value as Record<string, unknown>)[segment];
	}
	return value;
};

export const readMeterProperty = (
	properties: unknown,
	property: string,
): number | undefined => {
	const value = readMeterPath(properties, property);
	return Number.isSafeInteger(value) && (value as number) >= 0
		? (value as number)
		: undefined;
};

export const readUniqueMeterValue = (
	properties: unknown,
	property: string,
): string | undefined => {
	const value = readMeterPath(properties, property);
	if (typeof value === "string") return value;
	return Number.isSafeInteger(value) ? String(value) : undefined;
};

export const meterAcceptsEvent = (
	meter: DbMeter,
	properties: unknown,
): boolean => !meter.filter || isJsonSubset(meter.filter, properties);

const keepsUniqueValues = (meter: DbMeter) =>
	meter.aggregation === "UNIQUE_COUNT";

const emptyPartial = (meter: DbMeter): UsagePartial => ({
	eventCount: 0n,
	valueCount: 0n,
	sum: 0n,
	min: null,
	max: null,
	last: null,
	unique: keepsUniqueValues(meter) ? new Set() : null,
});

const isLater = (candidate: LastValue, current: LastValue) =>
	candidate.timestamp.getTime() !== current.timestamp.getTime()
		? candidate.timestamp > current.timestamp
		: candidate.id > current.id;

const addPartial = (
	target: UsagePartial,
	right: UsagePartial,
): UsagePartial => {
	target.eventCount += right.eventCount;
	target.valueCount += right.valueCount;
	target.sum += right.sum;
	if (right.min !== null && (target.min === null || right.min < target.min)) {
		target.min = right.min;
	}
	if (right.max !== null && (target.max === null || right.max > target.max)) {
		target.max = right.max;
	}
	if (
		right.last !== null &&
		(target.last === null || isLater(right.last, target.last))
	) {
		target.last = right.last;
	}
	if (target.unique && right.unique) {
		for (const value of right.unique) target.unique.add(value);
	}
	return target;
};

const addEvent = (
	target: UsagePartial,
	meter: DbMeter,
	event: DbUsageEvent,
): void => {
	if (!meterAcceptsEvent(meter, event.properties)) return;
	target.eventCount += 1n;
	const property = meter.aggregation_property;
	if (!property) return;
	if (target.unique) {
		const unique = readUniqueMeterValue(event.properties, property);
		if (unique !== undefined) target.unique.add(unique);
	}
	const read = readMeterProperty(event.properties, property);
	if (read === undefined) return;
	const value = BigInt(read);
	addPartial(target, {
		eventCount: 0n,
		valueCount: 1n,
		sum: value,
		min: value,
		max: value,
		last: { timestamp: event.timestamp, id: event.id, value },
		unique: null,
	});
};

const storedInteger = (value: unknown): bigint | null =>
	value === null || value === undefined ? null : BigInt(String(value));

const rollupPartial = (row: DbMeterUsageRollup): UsagePartial => {
	const last = storedInteger(row.last_value);
	return {
		eventCount: storedInteger(row.event_count) ?? 0n,
		valueCount: storedInteger(row.value_count) ?? 0n,
		sum: storedInteger(row.value_sum) ?? 0n,
		min: storedInteger(row.min_value),
		max: storedInteger(row.max_value),
		last:
			last === null || !row.last_timestamp || !row.last_event_id
				? null
				: {
						timestamp: row.last_timestamp,
						id: row.last_event_id,
						value: last,
					},
		unique: null,
	};
};

const safeNumber = (value: bigint, subject: string): number => {
	if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new Error(
			`${subject} ${value} is above ${Number.MAX_SAFE_INTEGER} and cannot be billed exactly`,
		);
	}
	return Number(value);
};

const rollupColumns = (partial: UsagePartial) => ({
	event_count: safeNumber(partial.eventCount, "Rollup event count"),
	value_count: safeNumber(partial.valueCount, "Rollup value count"),
	value_sum: safeNumber(partial.sum, "Rollup value sum"),
	min_value: partial.min === null ? null : Number(partial.min),
	max_value: partial.max === null ? null : Number(partial.max),
	last_value: partial.last === null ? null : Number(partial.last.value),
	last_timestamp: partial.last?.timestamp ?? null,
	last_event_id: partial.last?.id ?? null,
	updated_at: realClock.now(),
});

const measure = (meter: DbMeter, partial: UsagePartial): number => {
	if (meter.aggregation === "COUNT") {
		return safeNumber(partial.eventCount, `Meter ${meter.id} usage`);
	}
	if (!meter.aggregation_property) {
		throw new Error(`Meter ${meter.id} requires aggregation_property`);
	}
	switch (meter.aggregation) {
		case "UNIQUE_COUNT":
			return partial.unique?.size ?? 0;
		case "SUM":
			return safeNumber(partial.sum, `Meter ${meter.id} usage`);
		case "MAX":
			return Number(partial.max ?? 0n);
		case "MIN":
			return Number(partial.min ?? 0n);
		case "AVG":
			return partial.valueCount === 0n
				? 0
				: Number(
						(2n * partial.sum + partial.valueCount) / (2n * partial.valueCount),
					);
		case "LAST_DURING_PERIOD":
		case "LAST_EVER":
			return Number(partial.last?.value ?? 0n);
		default:
			return 0;
	}
};

export const bucketStartOf = (at: Date): Date =>
	new Date(Math.floor(at.getTime() / ROLLUP_BUCKET_MS) * ROLLUP_BUCKET_MS);

const bucketEndOf = (bucketStart: Date): Date =>
	new Date(bucketStart.getTime() + ROLLUP_BUCKET_MS);

const firstBucketAtOrAfter = (at: Date): Date => {
	const start = bucketStartOf(at);
	return start.getTime() === at.getTime() ? start : bucketEndOf(start);
};

const liveEvents = (meter: DbMeter, customerId: string): Where[] => [
	{ field: "customer_id", value: customerId },
	{ field: "name", value: meter.event_name },
	{ field: "canceled_at", value: null },
];

const scanEvents = async (
	ops: Pick<RollupOperations, "findMany">,
	filters: Where[],
	visit: (events: DbUsageEvent[]) => void,
): Promise<void> => {
	const [newest] = await ops.findMany("usage_events", filters, {
		limit: 1,
		sortBy: { field: "id", direction: "desc" },
	});
	if (!newest) return;
	const bounded: Where[] = [
		...filters,
		{ field: "id", value: newest.id, operator: "lte" },
	];
	let lastId: string | undefined;
	for (;;) {
		const page = await ops.findMany(
			"usage_events",
			lastId
				? [...bounded, { field: "id", value: lastId, operator: "gt" }]
				: bounded,
			{ limit: PAGE_SIZE, sortBy: { field: "id", direction: "asc" } },
		);
		visit(page);
		lastId = page.at(-1)?.id;
		if (page.length < PAGE_SIZE || !lastId) return;
	}
};

const rawPartial = async (
	ops: Pick<RollupOperations, "findMany">,
	meter: DbMeter,
	customerId: string,
	from: Date | null,
	to: Date,
	target: UsagePartial,
): Promise<void> => {
	await scanEvents(
		ops,
		[
			...liveEvents(meter, customerId),
			{ field: "timestamp", value: to, operator: "lt" },
			...(from
				? [{ field: "timestamp", value: from, operator: "gte" as const }]
				: []),
		],
		(events) => {
			for (const event of events) addEvent(target, meter, event);
		},
	);
};

const rollupRange = async (
	ops: Pick<RollupOperations, "findMany">,
	meter: DbMeter,
	customerId: string,
	from: Date | null,
	to: Date,
	target: UsagePartial,
): Promise<void> => {
	const range: Where[] = [
		{ field: "meter_id", value: meter.id },
		{ field: "customer_id", value: customerId },
		{ field: "bucket_start", value: to, operator: "lt" },
		...(from
			? [{ field: "bucket_start", value: from, operator: "gte" as const }]
			: []),
	];
	let cursor: Date | undefined;
	for (;;) {
		const page = await ops.findMany(
			"meter_usage_rollups",
			cursor
				? [...range, { field: "bucket_start", value: cursor, operator: "lt" }]
				: range,
			{
				limit: PAGE_SIZE,
				sortBy: { field: "bucket_start", direction: "desc" },
			},
		);
		for (const row of page) addPartial(target, rollupPartial(row));
		cursor = page.at(-1)?.bucket_start;
		if (page.length < PAGE_SIZE || !cursor) return;
	}
};

const intervalPartial = async (
	ops: Pick<RollupOperations, "findMany">,
	meter: DbMeter,
	customerId: string,
	from: Date | null,
	to: Date,
	target: UsagePartial,
): Promise<void> => {
	if (keepsUniqueValues(meter)) {
		await rawPartial(ops, meter, customerId, from, to, target);
		return;
	}
	const firstWhole = from ? firstBucketAtOrAfter(from) : null;
	const lastWholeEnd = bucketStartOf(to);
	if (firstWhole && firstWhole >= lastWholeEnd) {
		await rawPartial(ops, meter, customerId, from, to, target);
		return;
	}
	await rollupRange(ops, meter, customerId, firstWhole, lastWholeEnd, target);
	if (from && firstWhole && from < firstWhole) {
		await rawPartial(ops, meter, customerId, from, firstWhole, target);
	}
	if (lastWholeEnd < to) {
		await rawPartial(ops, meter, customerId, lastWholeEnd, to, target);
	}
};

const openIntervals = (
	start: Date,
	end: Date,
	excluded: readonly UsageWindow[],
): UsageWindow[] => {
	let intervals: UsageWindow[] = [{ start, end }];
	for (const window of excluded) {
		intervals = intervals.flatMap((interval) => {
			if (window.end <= interval.start || window.start >= interval.end) {
				return [interval];
			}
			const kept: UsageWindow[] = [];
			if (window.start > interval.start) {
				kept.push({ start: interval.start, end: window.start });
			}
			if (window.end < interval.end) {
				kept.push({ start: window.end, end: interval.end });
			}
			return kept;
		});
	}
	return intervals;
};

export const measureMeterUsage = async (
	ops: Pick<RollupOperations, "findMany">,
	meter: DbMeter,
	customerId: string,
	periodStart: Date,
	periodEnd: Date,
	billedElsewhere: readonly UsageWindow[] = [],
): Promise<number> => {
	const partial = emptyPartial(meter);
	if (meter.aggregation === "LAST_EVER") {
		await intervalPartial(ops, meter, customerId, null, periodEnd, partial);
		return measure(meter, partial);
	}
	for (const interval of openIntervals(
		periodStart,
		periodEnd,
		billedElsewhere,
	)) {
		await intervalPartial(
			ops,
			meter,
			customerId,
			interval.start,
			interval.end,
			partial,
		);
	}
	return measure(meter, partial);
};

const bucketWhere = (
	meterId: string,
	customerId: string,
	bucketStart: Date,
): Where[] => [
	{ field: "meter_id", value: meterId },
	{ field: "customer_id", value: customerId },
	{ field: "bucket_start", value: bucketStart },
];

const addToBucket = async (
	adapter: DBAdapter<SenlyOptions>,
	ops: RollupOperations,
	meter: DbMeter,
	customerId: string,
	bucketStart: Date,
	partial: UsagePartial,
): Promise<void> => {
	const where = bucketWhere(meter.id, customerId, bucketStart);
	for (;;) {
		const locked = await ops.update("meter_usage_rollups", where, {
			updated_at: realClock.now(),
		});
		if (locked) {
			await ops.update(
				"meter_usage_rollups",
				[{ field: "id", value: locked.id }],
				rollupColumns(addPartial(rollupPartial(locked), partial)),
			);
			return;
		}
		try {
			await runWithTransaction(
				adapter,
				async () =>
					ops.create("meter_usage_rollups", {
						meter_id: meter.id,
						customer_id: customerId,
						bucket_start: bucketStart,
						...rollupColumns(partial),
					}),
				{ nested: "savepoint" },
			);
			return;
		} catch (error) {
			if (!isUniqueConstraintViolation(error)) throw error;
		}
	}
};

export const applyEventToRollups = async (
	adapter: DBAdapter<SenlyOptions>,
	ops: RollupOperations,
	event: DbUsageEvent,
): Promise<void> => {
	if (!event.customer_id) return;
	const meters = await ops.findMany(
		"meters",
		[{ field: "event_name", value: event.name }],
		{ limit: 1000, sortBy: { field: "id", direction: "asc" } },
	);
	const bucketStart = bucketStartOf(event.timestamp);
	for (const meter of meters) {
		if (keepsUniqueValues(meter)) continue;
		if (!meterAcceptsEvent(meter, event.properties)) continue;
		const partial = emptyPartial(meter);
		addEvent(partial, meter, event);
		await addToBucket(
			adapter,
			ops,
			meter,
			event.customer_id,
			bucketStart,
			partial,
		);
	}
};

const writeBuckets = async (
	adapter: DBAdapter<SenlyOptions>,
	ops: RollupOperations,
	meter: DbMeter,
	customerId: string,
	buckets: Map<number, UsagePartial>,
): Promise<void> => {
	for (const [start, partial] of [...buckets].sort(([a], [b]) => a - b)) {
		if (partial.eventCount === 0n) continue;
		await addToBucket(
			adapter,
			ops,
			meter,
			customerId,
			new Date(start),
			partial,
		);
	}
};

export const rebuildRollupBucket = async (
	adapter: DBAdapter<SenlyOptions>,
	ops: RollupOperations,
	meter: DbMeter,
	customerId: string,
	bucketStart: Date,
): Promise<void> => {
	if (keepsUniqueValues(meter)) return;
	await ops.removeMany(
		"meter_usage_rollups",
		bucketWhere(meter.id, customerId, bucketStart),
	);
	const partial = emptyPartial(meter);
	await rawPartial(
		ops,
		meter,
		customerId,
		bucketStart,
		bucketEndOf(bucketStart),
		partial,
	);
	await writeBuckets(
		adapter,
		ops,
		meter,
		customerId,
		new Map([[bucketStart.getTime(), partial]]),
	);
};

export const rebuildCustomerRollups = async (
	adapter: DBAdapter<SenlyOptions>,
	ops: RollupOperations,
	meter: DbMeter,
	customerId: string,
): Promise<number> => {
	await ops.removeMany("meter_usage_rollups", [
		{ field: "meter_id", value: meter.id },
		{ field: "customer_id", value: customerId },
	]);
	if (keepsUniqueValues(meter)) return 0;
	const buckets = new Map<number, UsagePartial>();
	await scanEvents(ops, liveEvents(meter, customerId), (events) => {
		for (const event of events) {
			const start = bucketStartOf(event.timestamp).getTime();
			let partial = buckets.get(start);
			if (!partial) {
				partial = emptyPartial(meter);
				buckets.set(start, partial);
			}
			addEvent(partial, meter, event);
		}
	});
	await writeBuckets(adapter, ops, meter, customerId, buckets);
	let written = 0;
	for (const partial of buckets.values()) {
		if (partial.eventCount > 0n) written += 1;
	}
	return written;
};

export const nextRollupCustomer = async (
	ops: Pick<RollupOperations, "findMany">,
	meter: DbMeter,
	after: string | null,
): Promise<string | null> => {
	const above: Where[] = after
		? [{ field: "customer_id", value: after, operator: "gt" }]
		: [{ field: "customer_id", value: null, operator: "ne" }];
	const byCustomer = {
		limit: 1,
		sortBy: { field: "customer_id", direction: "asc" as const },
	};
	const [event] = await ops.findMany(
		"usage_events",
		[
			{ field: "name", value: meter.event_name },
			{ field: "canceled_at", value: null },
			...above,
		],
		byCustomer,
	);
	const [rollup] = await ops.findMany(
		"meter_usage_rollups",
		[{ field: "meter_id", value: meter.id }, ...above],
		byCustomer,
	);
	const candidates = [event?.customer_id, rollup?.customer_id].filter(
		(id): id is string => typeof id === "string",
	);
	if (candidates.length === 0) return null;
	return candidates.reduce((lowest, id) => (id < lowest ? id : lowest));
};

export const rebuildMeterRollups = async (
	adapter: DBAdapter<SenlyOptions>,
	ops: RollupOperations,
	meter: DbMeter,
	customerId?: string,
): Promise<{ customers: number; buckets: number }> => {
	if (customerId) {
		const buckets = await runWithTransaction(adapter, () =>
			rebuildCustomerRollups(adapter, ops, meter, customerId),
		);
		return { customers: 1, buckets };
	}
	let customers = 0;
	let buckets = 0;
	let after: string | null = null;
	for (;;) {
		const next = await nextRollupCustomer(ops, meter, after);
		if (!next) return { customers, buckets };
		buckets += await runWithTransaction(adapter, () =>
			rebuildCustomerRollups(adapter, ops, meter, next),
		);
		customers += 1;
		after = next;
	}
};
