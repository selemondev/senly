// STRUCTURAL: the deep-clone primitive every snapshot is built on, and its
// contract genuinely is "any value": the package's `JsonValue` cannot stand in,
// because it rejects `{ a: undefined }` and the functions and foreign class
// instances this walker deliberately passes through by identity.
const cloneAndFreeze = (
	value: unknown,
	seen: Map<object, unknown>,
): unknown => {
	if (typeof value !== "object" || value === null) return value;

	const existing = seen.get(value);
	if (existing !== undefined) return existing;

	if (Array.isArray(value)) {
		const copy: unknown[] = [];
		seen.set(value, copy);
		for (const item of value) copy.push(cloneAndFreeze(item, seen));
		return Object.freeze(copy);
	}

	if (value instanceof Date) {
		const copy = new Date(value.getTime());
		seen.set(value, copy);
		return Object.freeze(copy);
	}

	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return value;

	const copy = Object.create(prototype) as Record<PropertyKey, unknown>;
	seen.set(value, copy);
	for (const key of Reflect.ownKeys(value)) {
		copy[key] = cloneAndFreeze(
			(value as Record<PropertyKey, unknown>)[key],
			seen,
		);
	}
	return Object.freeze(copy);
};

// STRUCTURAL: the deep-equal half of that primitive — it decides whether two
// arbitrary snapshot values match, so neither side is known to share a type.
const sameSnapshotValueInner = (
	left: unknown,
	right: unknown,
	leftSeen: Map<object, object>,
	rightSeen: Map<object, object>,
): boolean => {
	if (Object.is(left, right)) return true;
	if (
		typeof left !== "object" ||
		left === null ||
		typeof right !== "object" ||
		right === null
	) {
		return false;
	}

	const leftIsDate = left instanceof Date;
	const rightIsDate = right instanceof Date;
	if (leftIsDate || rightIsDate) {
		return (
			leftIsDate && rightIsDate && Object.is(left.getTime(), right.getTime())
		);
	}

	const leftIsArray = Array.isArray(left);
	const rightIsArray = Array.isArray(right);
	if (leftIsArray !== rightIsArray) return false;

	if (!leftIsArray) {
		const leftPrototype = Object.getPrototypeOf(left);
		const rightPrototype = Object.getPrototypeOf(right);
		const leftIsPlain =
			leftPrototype === Object.prototype || leftPrototype === null;
		const rightIsPlain =
			rightPrototype === Object.prototype || rightPrototype === null;
		if (!leftIsPlain || !rightIsPlain || leftPrototype !== rightPrototype) {
			return false;
		}
	}

	const knownRight = leftSeen.get(left);
	if (knownRight !== undefined) return knownRight === right;
	if (rightSeen.has(right)) return false;
	leftSeen.set(left, right);
	rightSeen.set(right, left);

	if (leftIsArray && rightIsArray) {
		if (left.length !== right.length) return false;
		for (let index = 0; index < left.length; index += 1) {
			if (
				!sameSnapshotValueInner(left[index], right[index], leftSeen, rightSeen)
			) {
				return false;
			}
		}
		return true;
	}

	const leftRecord = left as Record<PropertyKey, unknown>;
	const rightRecord = right as Record<PropertyKey, unknown>;
	const leftKeys = Reflect.ownKeys(left);
	const rightKeys = Reflect.ownKeys(right);
	if (leftKeys.length !== rightKeys.length) return false;
	for (const key of leftKeys) {
		if (!Object.hasOwn(right, key)) return false;
		if (
			!sameSnapshotValueInner(
				leftRecord[key],
				rightRecord[key],
				leftSeen,
				rightSeen,
			)
		) {
			return false;
		}
	}
	return true;
};

/**
 * Compare values by the semantics of `immutableSnapshot`.
 *
 * Arrays, dates, and plain objects compare by value. Functions and opaque
 * objects compare by identity because snapshots retain them by identity.
 *
 * STRUCTURAL: both sides are arbitrary snapshot values, and the functions and
 * opaque objects compared by identity here are exactly what no domain type of
 * this package describes.
 */
export const sameSnapshotValue = (left: unknown, right: unknown): boolean =>
	sameSnapshotValueInner(left, right, new Map(), new Map());

/** Returns a detached, deeply frozen snapshot of arrays and plain IR objects. */
export const immutableSnapshot = <T>(value: T): T =>
	cloneAndFreeze(value, new Map()) as T;

// STRUCTURAL: asks whether an arbitrary object graph is frozen the way
// `immutableSnapshot` freezes it; the question is about the graph, not about
// any one domain type.
export const isImmutableSnapshot = (root: unknown): boolean => {
	const pending = [root];
	const seen = new WeakSet<object>();
	while (pending.length > 0) {
		const value = pending.pop();
		if (typeof value !== "object" || value === null || seen.has(value))
			continue;
		seen.add(value);
		const prototype = Object.getPrototypeOf(value);
		if (
			!Array.isArray(value) &&
			prototype !== Object.prototype &&
			prototype !== null
		) {
			continue;
		}
		if (!Object.isFrozen(value)) return false;
		for (const key of Reflect.ownKeys(value)) {
			pending.push((value as Record<PropertyKey, unknown>)[key]);
		}
	}
	return true;
};
