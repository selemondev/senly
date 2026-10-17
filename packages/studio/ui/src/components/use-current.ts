import { type RefObject, useEffect, useRef } from "react";

export const useCurrent = <T>(value: T): RefObject<T> => {
	const current = useRef(value);
	useEffect(() => {
		current.current = value;
	}, [value]);
	return current;
};
