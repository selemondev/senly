import { useDebouncer } from "@tanstack/react-pacer";
import type { Debouncer } from "@tanstack/react-pacer";
import { useEffect, useRef, useState } from "react";

export const SEARCH_WAIT_MS = 250;

export type TermDebouncer = Pick<
	Debouncer<(term: string) => void>,
	"maybeExecute" | "flush" | "cancel"
>;

export type SearchTermActions = {
	/** A keystroke: waits out a pause, except that an emptied box applies now. */
	change: (next: string) => void;
	/** Enter: applies whatever is still waiting now. */
	submit: () => void;
	/** The clear button: empties the box and applies that now. */
	clear: () => void;
};

export type SearchBox = SearchTermActions & { term: string };

/** Kept apart from React so tests can drive it with fake timers. */
export const searchTermActions = (
	debouncer: TermDebouncer,
	show: (term: string) => void,
	apply: (term: string) => void,
): SearchTermActions => {
	const now = (term: string): void => {
		debouncer.cancel();
		apply(term);
	};
	return {
		change: (next) => {
			show(next);
			// Emptying the box is a decision, not a word in progress.
			if (next.trim() === "") now(next);
			else debouncer.maybeExecute(next);
		},
		submit: () => debouncer.flush(),
		clear: () => {
			show("");
			now("");
		},
	};
};

/** Base UI's `onInputValueChange` reasons that carry the reader's own input. */
const READER_INPUT = {
	"input-change": true,
	"input-paste": true,
	"input-clear": true,
} satisfies Record<string, true>;

/** Base UI also fills the input with a picked item's label; searching that label could empty the reopened list, so those fills drop the search. */
export const searchComboboxInput = (
	actions: SearchTermActions,
	next: string,
	reason: string,
): void => {
	if (Object.hasOwn(READER_INPUT, reason)) actions.change(next);
	else actions.clear();
};

/** `onApply` runs once per settled term; an `applied` changed elsewhere re-seeds the box and drops any pending term. */
export const useSearchTerm = (
	applied: string,
	onApply: (term: string) => void,
): SearchBox => {
	const [term, setTerm] = useState(applied);
	// Compared trimmed because some schemas trim the URL echo, which would otherwise eat a space the reader just typed.
	const written = useRef(applied);
	const apply = (next: string): void => {
		written.current = next;
		onApply(next);
	};
	const debouncer = useDebouncer(apply, { wait: SEARCH_WAIT_MS });

	useEffect(() => {
		if (applied.trim() === written.current.trim()) return;
		written.current = applied;
		debouncer.cancel();
		setTerm(applied);
	}, [applied, debouncer]);

	return { term, ...searchTermActions(debouncer, setTerm, apply) };
};
