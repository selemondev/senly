export function mergeProps<Base extends object, Overrides extends object>(
	base: Base,
	overrides: Overrides,
): Base & Overrides {
	const merged = { ...base, ...overrides };
	const handlers = new Map(Object.entries(base));
	for (const [key, override] of Object.entries(overrides)) {
		const inner = handlers.get(key);
		if (
			key.startsWith("on") &&
			inner instanceof Function &&
			override instanceof Function
		) {
			Object.assign(merged, {
				[key]: (event: Event) => {
					override(event);
					if (!event.defaultPrevented) inner(event);
				},
			});
		}
	}
	return merged;
}
