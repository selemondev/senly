import * as z from "zod";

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
import type { JsonValue } from "@/core/utils/metadata";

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

// STRUCTURAL: narrows arbitrary stored JSON values to plain non-array objects before key traversal.
const isPlainJsonObject = (
	value: unknown,
): value is Record<string, JsonValue> =>
	value instanceof Object &&
	!Array.isArray(value) &&
	!(value instanceof Function);

// STRUCTURAL: compares two arbitrary stored JSON values for containment.
export const isJsonSubset = (expected: unknown, actual: unknown): boolean => {
	if (!isPlainJsonObject(expected)) {
		return Object.is(expected, actual);
	}
	if (!isPlainJsonObject(actual)) {
		return false;
	}
	return Object.entries(expected).every(([key, value]) =>
		isJsonSubset(value, actual[key]),
	);
};

// STRUCTURAL: walks a dotted path through arbitrary event properties.
const readMeterPath = (properties: unknown, property: string): unknown => {
	let value: unknown = properties;
	for (const segment of property.split(".")) {
		if (!isPlainJsonObject(value)) {
			return undefined;
		}
		value = value[segment];
	}
	return value;
};

// STRUCTURAL: reads a non-negative safe integer from arbitrary JSON event properties at a dotted path.
export const readMeterProperty = (
	properties: unknown,
	property: string,
): number | undefined => {
	const parsed = z.number().safeParse(readMeterPath(properties, property));
	return parsed.success && Number.isSafeInteger(parsed.data) && parsed.data >= 0
		? parsed.data
		: undefined;
};

// STRUCTURAL: reads a string or safe integer identifier from arbitrary JSON event properties at a dotted path.
export const readUniqueMeterValue = (
	properties: unknown,
	property: string,
): string | undefined => {
	const value = readMeterPath(properties, property);
	const parsedString = z.string().safeParse(value);
	if (parsedString.success) return parsedString.data;
	const parsedNumber = z.number().safeParse(value);
	return parsedNumber.success && Number.isSafeInteger(parsedNumber.data)
		? String(parsedNumber.data)
		: undefined;
};

// STRUCTURAL: matches a meter's JSON subset filter against arbitrary JSON event properties.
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

const storedInteger = (
	value: string | number | bigint | null | undefined,
): bigint | null =>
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
	rollupsReady: boolean,
): Promise<void> => {
	if (!rollupsReady || keepsUniqueValues(meter)) {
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
	const rollupsReady = meter.rollups_ready_at !== null;
	if (meter.aggregation === "LAST_EVER") {
		await intervalPartial(
			ops,
			meter,
			customerId,
			null,
			periodEnd,
			partial,
			rollupsReady,
		);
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
			rollupsReady,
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

const lockBucket = async (
	adapter: DBAdapter<SenlyOptions>,
	ops: RollupOperations,
	meterId: string,
	customerId: string,
	bucketStart: Date,
): Promise<DbMeterUsageRollup> => {
	const where = bucketWhere(meterId, customerId, bucketStart);
	for (;;) {
		const locked = await ops.update("meter_usage_rollups", where, {
			updated_at: realClock.now(),
		});
		if (locked) return locked;
		try {
			return await runWithTransaction(
				adapter,
				async () =>
					ops.create("meter_usage_rollups", {
						meter_id: meterId,
						customer_id: customerId,
						bucket_start: bucketStart,
						...rollupColumns({
							eventCount: 0n,
							valueCount: 0n,
							sum: 0n,
							min: null,
							max: null,
							last: null,
							unique: null,
						}),
					}),
				{ nested: "savepoint" },
			);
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
		const locked = await lockBucket(
			adapter,
			ops,
			meter.id,
			event.customer_id,
			bucketStart,
		);
		await ops.update(
			"meter_usage_rollups",
			[{ field: "id", value: locked.id }],
			rollupColumns(addPartial(rollupPartial(locked), partial)),
		);
	}
};

export const recountRollupBucket = async (
	adapter: DBAdapter<SenlyOptions>,
	ops: RollupOperations,
	meter: DbMeter,
	customerId: string,
	bucketStart: Date,
): Promise<boolean> => {
	if (keepsUniqueValues(meter)) return false;
	const locked = await lockBucket(
		adapter,
		ops,
		meter.id,
		customerId,
		bucketStart,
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
	await ops.update(
		"meter_usage_rollups",
		[{ field: "id", value: locked.id }],
		rollupColumns(partial),
	);
	return partial.eventCount > 0n;
};

const customerBuckets = async (
	ops: Pick<RollupOperations, "findMany">,
	meter: DbMeter,
	customerId: string,
): Promise<number[]> => {
	const starts = new Set<number>();
	await scanEvents(ops, liveEvents(meter, customerId), (events) => {
		for (const event of events) {
			starts.add(bucketStartOf(event.timestamp).getTime());
		}
	});
	const scope: Where[] = [
		{ field: "meter_id", value: meter.id },
		{ field: "customer_id", value: customerId },
	];
	let cursor: Date | undefined;
	for (;;) {
		const page = await ops.findMany(
			"meter_usage_rollups",
			cursor
				? [...scope, { field: "bucket_start", value: cursor, operator: "gt" }]
				: scope,
			{ limit: PAGE_SIZE, sortBy: { field: "bucket_start", direction: "asc" } },
		);
		for (const row of page) starts.add(row.bucket_start.getTime());
		cursor = page.at(-1)?.bucket_start;
		if (page.length < PAGE_SIZE || !cursor) break;
	}
	return [...starts].sort((a, b) => a - b);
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
		(id): id is string => id !== undefined && id !== null,
	);
	if (candidates.length === 0) return null;
	return candidates.reduce((lowest, id) => (id < lowest ? id : lowest));
};

const sameDefinition = (left: DbMeter, right: DbMeter) =>
	left.event_name === right.event_name &&
	left.aggregation === right.aggregation &&
	(left.aggregation_property ?? null) ===
		(right.aggregation_property ?? null) &&
	isJsonSubset(left.filter ?? null, right.filter ?? null) &&
	isJsonSubset(right.filter ?? null, left.filter ?? null);

export interface MeterRollupRebuild {
	customers: number;
	buckets: number;
	completed: boolean;
}

export const rebuildMeterRollups = async (
	adapter: DBAdapter<SenlyOptions>,
	ops: RollupOperations,
	meterId: string,
	options: { customerId?: string; markReady?: boolean } = {},
): Promise<MeterRollupRebuild | null> => {
	const [meter] = await ops.findMany(
		"meters",
		[{ field: "id", value: meterId }],
		{ limit: 1 },
	);
	if (!meter) return null;
	const rebuildCustomer = (customerId: string) =>
		runWithTransaction(
			adapter,
			async () => {
				const [current] = await ops.findMany(
					"meters",
					[{ field: "id", value: meter.id }],
					{ limit: 1, lock: "share" },
				);
				if (!current || !sameDefinition(current, meter)) return null;
				let buckets = 0;
				for (const start of await customerBuckets(ops, meter, customerId)) {
					const counted = await recountRollupBucket(
						adapter,
						ops,
						meter,
						customerId,
						new Date(start),
					);
					if (counted) buckets += 1;
				}
				return buckets;
			},
			{ requireTransaction: true },
		);
	if (options.customerId) {
		const buckets = await rebuildCustomer(options.customerId);
		return {
			customers: buckets === null ? 0 : 1,
			buckets: buckets ?? 0,
			completed: buckets !== null,
		};
	}
	let customers = 0;
	let buckets = 0;
	let after: string | null = null;
	for (;;) {
		const next = await nextRollupCustomer(ops, meter, after);
		if (!next) break;
		const rebuilt = await rebuildCustomer(next);
		if (rebuilt === null) return { customers, buckets, completed: false };
		buckets += rebuilt;
		customers += 1;
		after = next;
	}
	if (!options.markReady) return { customers, buckets, completed: true };
	const marked = await runWithTransaction(
		adapter,
		async () => {
			const [current] = await ops.findMany(
				"meters",
				[{ field: "id", value: meter.id }],
				{ limit: 1, lock: "update" },
			);
			if (!current || !sameDefinition(current, meter)) return false;
			await ops.update("meters", [{ field: "id", value: meter.id }], {
				rollups_ready_at: realClock.now(),
			});
			return true;
		},
		{ requireTransaction: true },
	);
	return { customers, buckets, completed: marked };
};
