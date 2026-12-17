import { useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { markErrors, recheckErrors } from "./field-errors";
import type { FieldErrorState, FieldErrorTree } from "./field-errors";

export const useFieldErrors = <TValues, TErrors extends FieldErrorTree>(
	values: TValues,
	check: (values: TValues) => TErrors,
	noErrors: NoInfer<TErrors>,
): [TErrors, Dispatch<SetStateAction<TErrors>>] => {
	const latest = useRef({ check, noErrors });
	const [state, setState] = useState<FieldErrorState<TErrors>>(() => ({
		marked: noErrors,
		shown: noErrors,
	}));
	const [setErrors] = useState(
		() =>
			(action: SetStateAction<TErrors>): void =>
				setState((current) => markErrors(current, action)),
	);

	useLayoutEffect(() => {
		latest.current = { check, noErrors };
	});

	useLayoutEffect(() => {
		setState((current) =>
			recheckErrors(current, latest.current.noErrors, () =>
				latest.current.check(values),
			),
		);
	}, [values]);

	return [state.shown, setErrors];
};
