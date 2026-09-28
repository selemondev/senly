import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";

import { useRegisterActions } from "../shell/action-registry";
import type { StudioAction } from "../shell/action-registry";

/** Each row's primary cell carries the one real link to its record. */
const ROW_LINK = ".domain-rows__link";

/**
 * The row J/K lands on, stopping at either end. With no row focused the
 * list is entered at the end the step points to.
 */
export const stepRow = (
	current: number,
	count: number,
	step: 1 | -1,
): number | null => {
	if (count === 0) return null;
	if (current < 0) return step === 1 ? 0 : count - 1;
	return Math.min(Math.max(current + step, 0), count - 1);
};

const scrollParent = (element: HTMLElement): HTMLElement | null => {
	for (
		let node = element.parentElement;
		node !== null;
		node = node.parentElement
	) {
		const overflow = getComputedStyle(node).overflowY;
		if (overflow === "auto" || overflow === "scroll") return node;
	}
	return null;
};

const revealRow = (row: HTMLElement): void => {
	row.scrollIntoView({ block: "nearest" });
	// The header cells stick to the scroller's top edge, so a row scrolled
	// there would sit under them.
	const head = row.closest("table")?.querySelector("thead th");
	if (head === null || head === undefined) return;
	const covered =
		head.getBoundingClientRect().bottom - row.getBoundingClientRect().top;
	if (covered > 0) scrollParent(row)?.scrollBy({ top: -covered });
};

/**
 * `lastRow` is the row that last held focus, including focus on any other
 * control in it. It stands in for the active element because an action run
 * from the palette runs with focus in the palette.
 */
const focusRow = (
	container: HTMLElement | null,
	lastRow: Element | null,
	step: 1 | -1,
): void => {
	if (container === null) return;
	const links = Array.from(container.querySelectorAll<HTMLElement>(ROW_LINK));
	// A row replaced by a new page or filter is no longer in `links`, so the
	// list is entered afresh.
	const current = links.findIndex((link) => link.closest("tr") === lastRow);
	const next = stepRow(current, links.length, step);
	if (next === null) return;
	const link = links[next];
	if (link === undefined) return;
	link.focus({ preventScroll: true });
	revealRow(link.closest("tr") ?? link);
};

type ListHotkeys = {
	/** Action id prefix, e.g. `invoices`. */
	resource: string;
	/** The page's search or filter box; pages without one omit it. */
	search?: { ref: RefObject<HTMLInputElement | null>; label: string };
	/** Whether rows are on screen, so row stepping is only offered when it can move. */
	hasRows: boolean;
	/** The Create button's action; omit it whenever that button is disabled. */
	create?: { label: string; run: () => void };
};

/**
 * Registers the list-page shortcuts: `/` search, `J`/`K` row focus and `N`
 * create. Returns the ref for the page's `.domain-rows` element.
 */
export const useListHotkeys = ({
	resource,
	search,
	hasRows,
	create,
}: ListHotkeys): RefObject<HTMLDivElement | null> => {
	const rows = useRef<HTMLDivElement>(null);
	const lastRow = useRef<Element | null>(null);
	useEffect(() => {
		// Listening on the document, not the rows element, because the rows
		// element is replaced when the page swaps to the error panel and back.
		const remember = (event: FocusEvent): void => {
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (rows.current?.contains(target) !== true) return;
			const row = target.closest("tr");
			if (row !== null && row.querySelector(ROW_LINK) !== null) {
				lastRow.current = row;
			}
		};
		document.addEventListener("focusin", remember);
		return () => document.removeEventListener("focusin", remember);
	}, []);

	// Pages hand over a fresh closure each render; reading the latest one
	// keeps the registered actions, and so their key bindings, stable.
	const runCreate = useRef(create?.run);
	useLayoutEffect(() => {
		runCreate.current = create?.run;
	});

	const searchRef = search?.ref;
	const searchLabel = search?.label;
	const createLabel = create?.label;

	const actions = useMemo(() => {
		const list: StudioAction[] = [];
		if (searchRef !== undefined && searchLabel !== undefined) {
			list.push({
				id: `${resource}.search`,
				label: searchLabel,
				group: "This page",
				hotkey: { key: "/" },
				keywords: ["find", "filter"],
				run: () => {
					searchRef.current?.focus();
					searchRef.current?.select();
				},
			});
		}
		if (hasRows) {
			list.push(
				{
					id: `${resource}.next_row`,
					label: "Next row",
					group: "This page",
					hotkey: { key: "J" },
					keywords: ["down", "move"],
					run: () => focusRow(rows.current, lastRow.current, 1),
				},
				{
					id: `${resource}.previous_row`,
					label: "Previous row",
					group: "This page",
					hotkey: { key: "K" },
					keywords: ["up", "move"],
					run: () => focusRow(rows.current, lastRow.current, -1),
				},
			);
		}
		if (createLabel !== undefined) {
			list.push({
				id: `${resource}.create`,
				label: createLabel,
				group: "This page",
				hotkey: { key: "N" },
				keywords: ["new", "add"],
				run: () => runCreate.current?.(),
			});
		}
		return list;
	}, [resource, searchRef, searchLabel, hasRows, createLabel]);

	useRegisterActions(actions);
	return rows;
};
