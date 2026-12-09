const isNonNullObject = (value: unknown): value is object =>
	Object(value) === value && !(value instanceof Function);

// STRUCTURAL: reads an own property of an arbitrary plain object or array during snapshot traversal.
const readOwnProperty = (target: unknown, key: PropertyKey): unknown => {
	const descriptor = Object.getOwnPropertyDescriptor(target, key);
	if (descriptor === undefined) return undefined;
	return descriptor.get !== undefined
		? descriptor.get.call(target)
		: descriptor.value;
};

// STRUCTURAL: clones any value; `JsonValue` rejects `{ a: undefined }` and the functions kept by identity.
const cloneAndFreeze = (
	value: unknown,
	seen: Map<object, unknown>,
): unknown => {
	if (!isNonNullObject(value)) return value;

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

	const copy: object = Object.create(prototype);
	seen.set(value, copy);
	for (const key of Reflect.ownKeys(value)) {
		Reflect.set(copy, key, cloneAndFreeze(readOwnProperty(value, key), seen));
	}
	return Object.freeze(copy);
};

// STRUCTURAL: compares two arbitrary snapshot values, so neither side has a known type.
const sameSnapshotValueInner = (
	left: unknown,
	right: unknown,
	leftSeen: Map<object, object>,
	rightSeen: Map<object, object>,
): boolean => {
	if (Object.is(left, right)) return true;
	if (!isNonNullObject(left) || !isNonNullObject(right)) {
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

	const leftKeys = Reflect.ownKeys(left);
	const rightKeys = Reflect.ownKeys(right);
	if (leftKeys.length !== rightKeys.length) return false;
	for (const key of leftKeys) {
		if (!Object.hasOwn(right, key)) return false;
		if (
			!sameSnapshotValueInner(
				readOwnProperty(left, key),
				readOwnProperty(right, key),
				leftSeen,
				rightSeen,
			)
		) {
			return false;
		}
	}
	return true;
};

/** STRUCTURAL: compares arbitrary snapshot values; functions and opaque objects compare by identity. */
export const sameSnapshotValue = (left: unknown, right: unknown): boolean =>
	sameSnapshotValueInner(left, right, new Map(), new Map());

/** Returns a detached, deeply frozen snapshot of arrays and plain IR objects. */
export const immutableSnapshot = <T>(value: T): T => {
	// SAFETY: `cloneAndFreeze` preserves the runtime structure and type of `value` across primitives, dates, arrays, plain objects, and opaque values.
	return cloneAndFreeze(value, new Map()) as T;
};

// STRUCTURAL: checks whether an arbitrary object graph is frozen the way `immutableSnapshot` freezes it.
export const isImmutableSnapshot = (root: unknown): boolean => {
	const pending = [root];
	const seen = new WeakSet<object>();
	while (pending.length > 0) {
		const value = pending.pop();
		if (!isNonNullObject(value) || seen.has(value)) continue;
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
			pending.push(readOwnProperty(value, key));
		}
	}
	return true;
};
