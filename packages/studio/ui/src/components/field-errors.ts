import type { SetStateAction } from "react";

export type FieldErrorTree =
	| string
	| undefined
	| readonly FieldErrorTree[]
	| { readonly [field: string]: FieldErrorTree };

export type FieldErrorState<TErrors extends FieldErrorTree> = {
	marked: TErrors;
	shown: TErrors;
};

const shownOnly = (
	marked: FieldErrorTree,
	fresh: FieldErrorTree,
): FieldErrorTree => {
	if (marked === undefined || fresh === undefined) return undefined;
	if (Array.isArray(marked)) {
		return marked.map((entry, at) =>
			shownOnly(entry, Array.isArray(fresh) ? fresh[at] : undefined),
		);
	}
	if (!(marked instanceof Object)) return fresh;
	if (!(fresh instanceof Object)) return undefined;
	const freshFields = new Map(Object.entries(fresh));
	const kept: { [field: string]: FieldErrorTree } = {};
	for (const [field, entry] of Object.entries(marked)) {
		const next = shownOnly(entry, freshFields.get(field));
		if (next !== undefined) kept[field] = next;
	}
	return kept;
};

export const verdictErrors = <TErrors extends FieldErrorTree>(
	verdict: { state: string; errors?: TErrors },
	none: NoInfer<TErrors>,
): TErrors => verdict.errors ?? none;

export const markErrors = <TErrors extends FieldErrorTree>(
	state: FieldErrorState<TErrors>,
	action: SetStateAction<TErrors>,
): FieldErrorState<TErrors> =>
	action instanceof Function
		? { marked: action(state.marked), shown: action(state.shown) }
		: { marked: action, shown: action };

export const recheckErrors = <TErrors extends FieldErrorTree>(
	state: FieldErrorState<TErrors>,
	none: TErrors,
	check: () => TErrors,
): FieldErrorState<TErrors> => {
	if (JSON.stringify(state.marked) === JSON.stringify(none)) return state;
	// SAFETY: shownOnly returns `fresh` cut down to the fields `marked` holds, and every field of a TErrors is optional.
	const shown = (shownOnly(state.marked, check()) ?? none) as TErrors;
	return JSON.stringify(shown) === JSON.stringify(state.shown)
		? state
		: { marked: state.marked, shown };
};
