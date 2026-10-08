import { useState } from "react";

/** A prop pair that is controlled when `value` is defined; the setter skips calls that change nothing. */
export function useControllable<T>(
	value: T | undefined,
	initial: T,
	onChange: ((next: T) => void) | undefined,
) {
	const [uncontrolled, setUncontrolled] = useState(initial);
	const current = value === undefined ? uncontrolled : value;
	const set = (next: T) => {
		if (Object.is(next, current)) return;
		if (value === undefined) setUncontrolled(next);
		onChange?.(next);
	};
	return [current, set] as const;
}
