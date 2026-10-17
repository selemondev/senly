import { useEffect, useRef } from "react";

export const useResetOnOpen = (
	open: boolean,
	{ isPending, reset }: { isPending: boolean; reset: () => void },
): void => {
	const wasOpen = useRef(open);
	useEffect(() => {
		const opening = open && !wasOpen.current;
		wasOpen.current = open;
		if (opening && !isPending) reset();
	}, [open, isPending, reset]);
};
