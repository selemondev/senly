import { useDebouncer } from "@tanstack/react-pacer";
import type { Debouncer } from "@tanstack/react-pacer";
import { useEffect, useRef, useState } from "react";

export const SEARCH_WAIT_MS = 150;

export type TermDebouncer = Pick<
	Debouncer<(term: string) => void>,
	"maybeExecute" | "flush" | "cancel"
>;

export type SearchTermActions = {
	change: (next: string) => void;
	submit: () => void;
	clear: () => void;
};

export type SearchBox = SearchTermActions & { term: string };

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

const READER_INPUT = {
	"input-change": true,
	"input-paste": true,
	"input-clear": true,
} satisfies Record<string, true>;

export const searchComboboxInput = (
	actions: SearchTermActions,
	next: string,
	reason: string,
): void => {
	if (Object.hasOwn(READER_INPUT, reason)) actions.change(next);
	else actions.clear();
};

export const useSearchTerm = (
	applied: string,
	onApply: (term: string) => void,
): SearchBox => {
	const [term, setTerm] = useState(applied);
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
