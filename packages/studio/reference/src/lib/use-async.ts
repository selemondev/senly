import { useEffect, useRef, useState } from "react";

/**
 * A one-request-at-a-time async read keyed by a string.
 *
 * The reference makes exactly two requests and this app carries no server
 * state beyond them, so a query library would be more moving parts than the
 * problem has. The last successful value is retained across a key change, which
 * is what lets the shell stay on screen while a version switch loads.
 */
export type AsyncState<T> = {
	pending: boolean;
	/** Last successful value, or `null` before the first one arrives. */
	value: T | null;
	error: unknown;
};

export const useAsync = <T>(
	key: string | null,
	load: () => Promise<T>,
): AsyncState<T> => {
	const [state, setState] = useState<AsyncState<T>>({
		pending: key !== null,
		value: null,
		error: null,
	});

	// The loader closes over props that change every render; only the key
	// decides when to re-run, so read it through a ref.
	const loader = useRef(load);
	loader.current = load;

	useEffect(() => {
		if (key === null) {
			setState({ pending: false, value: null, error: null });
			return;
		}
		let live = true;
		setState((previous) => ({ ...previous, pending: true, error: null }));
		loader
			.current()
			.then((value) => {
				if (live) setState({ pending: false, value, error: null });
			})
			.catch((cause: unknown) => {
				if (live) {
					setState((previous) => ({
						pending: false,
						value: previous.value,
						error: cause,
					}));
				}
			});
		return () => {
			live = false;
		};
	}, [key]);

	return state;
};
