import { useLayoutEffect, useRef } from "react";

export const useAddedRowFocus = (count: number) => {
	const lastKey = useRef<HTMLInputElement>(null);
	const previous = useRef(count);

	useLayoutEffect(() => {
		if (count > previous.current) lastKey.current?.focus();
		previous.current = count;
	}, [count]);

	return lastKey;
};
