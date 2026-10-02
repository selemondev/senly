import { useEffect, useRef, useState } from "react";

/** Keeps the last value across a key change so the shell stays visible while a new version loads. */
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

	// The loader changes every render; only the key decides when to re-run.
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
