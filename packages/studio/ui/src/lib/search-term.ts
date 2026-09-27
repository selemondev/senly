import { useDebouncer } from "@tanstack/react-pacer";
import type { Debouncer } from "@tanstack/react-pacer";
import { useEffect, useRef, useState } from "react";

/** How long typing has to pause before a search box's term is applied. */
export const SEARCH_WAIT_MS = 250;

/** The debouncer calls a search box needs; a pacer `Debouncer` provides them. */
export type TermDebouncer = Pick<
	Debouncer<(term: string) => void>,
	"maybeExecute" | "flush" | "cancel"
>;

/** What a search box's input calls. */
export type SearchTermActions = {
	/** A keystroke: waits out a pause, except that an emptied box applies now. */
	change: (next: string) => void;
	/** Enter: applies whatever is still waiting now. */
	submit: () => void;
	/** The clear button: empties the box and applies that now. */
	clear: () => void;
};

/** A search box's state: what it shows, and what its input calls. */
export type SearchBox = SearchTermActions & { term: string };

/**
 * The rules every search box follows, apart from React so they can be driven
 * with fake timers. `show` updates the box on every call; `apply` only runs
 * for a term the reader settled on, through `debouncer` or at once.
 */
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

/**
 * A combobox's `onInputValueChange`. Base UI also fills the input itself
 * with the picked item's label (`item-press`, `none`); searching that label
 * would ask for a term the lane may never match and leave the reopened list
 * empty, so those fills drop the search instead.
 */
export const searchComboboxInput = (
	actions: SearchTermActions,
	next: string,
	reason: string,
): void => {
	if (Object.hasOwn(READER_INPUT, reason)) actions.change(next);
	else actions.clear();
};

/**
 * A search box over `applied`, the term a query reads (often a URL param).
 * The box shows every keystroke; `onApply` receives a term once typing
 * pauses, so a query or URL write happens once per settled term rather than
 * once per keystroke. An `applied` changed elsewhere, such as a cleared
 * filter or the back button, re-seeds the box and drops any pending term.
 */
export const useSearchTerm = (
	applied: string,
	onApply: (term: string) => void,
): SearchBox => {
	const [term, setTerm] = useState(applied);
	// The last term this box applied. Compared trimmed because some search
	// schemas trim on the way back from the URL, and re-seeding from that echo
	// would eat the space the reader just typed between two words.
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
