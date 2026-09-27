import { Debouncer } from "@tanstack/react-pacer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	SEARCH_WAIT_MS,
	searchComboboxInput,
	searchTermActions,
} from "../src/lib/search-term";
import type { SearchTermActions } from "../src/lib/search-term";

/**
 * The rules every Studio search box follows, driven through a real pacer
 * debouncer: the box shows each keystroke at once, while the term a query or
 * URL reads only moves once the reader settles on one.
 */
const box = () => {
	const shown: string[] = [];
	const applied: string[] = [];
	const debouncer = new Debouncer((term: string) => applied.push(term), {
		wait: SEARCH_WAIT_MS,
	});
	const actions = searchTermActions(
		debouncer,
		(term) => shown.push(term),
		(term) => applied.push(term),
	);
	return { actions, shown, applied };
};

const type = (actions: SearchTermActions, word: string): void => {
	for (let end = 1; end <= word.length; end += 1) {
		actions.change(word.slice(0, end));
		vi.advanceTimersByTime(40);
	}
};

describe("search term", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("applies a term once typing has paused for 250 ms", () => {
		const { actions, applied } = box();
		actions.change("a");
		vi.advanceTimersByTime(249);
		expect(applied).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(applied).toEqual(["a"]);
	});

	it("applies a burst of keystrokes once, as its last term", () => {
		const { actions, shown, applied } = box();
		type(actions, "acme c");
		expect(shown).toEqual(["a", "ac", "acm", "acme", "acme ", "acme c"]);
		expect(applied).toEqual([]);
		vi.runAllTimers();
		expect(applied).toEqual(["acme c"]);
	});

	it("applies the pending term on Enter without waiting", () => {
		const { actions, applied } = box();
		type(actions, "acme");
		actions.submit();
		expect(applied).toEqual(["acme"]);
		vi.runAllTimers();
		expect(applied).toEqual(["acme"]);
	});

	it("applies nothing on Enter when nothing is waiting", () => {
		const { actions, applied } = box();
		actions.submit();
		vi.runAllTimers();
		expect(applied).toEqual([]);
	});

	it("clears now and drops the term still waiting", () => {
		const { actions, shown, applied } = box();
		type(actions, "acme");
		actions.clear();
		expect(shown.at(-1)).toBe("");
		expect(applied).toEqual([""]);
		vi.runAllTimers();
		expect(applied).toEqual([""]);
	});

	it("applies an emptied box now, as a clear", () => {
		const { actions, applied } = box();
		type(actions, "ab");
		actions.change("a");
		actions.change("");
		expect(applied).toEqual([""]);
		vi.runAllTimers();
		expect(applied).toEqual([""]);
	});

	it("searches what the reader types or pastes into a combobox", () => {
		const { actions, applied } = box();
		searchComboboxInput(actions, "bar", "input-change");
		vi.runAllTimers();
		searchComboboxInput(actions, "otieno", "input-paste");
		vi.runAllTimers();
		expect(applied).toEqual(["bar", "otieno"]);
	});

	it("drops the search when the combobox fills its input with a pick", () => {
		const { actions, applied } = box();
		type(actions, "bara");
		searchComboboxInput(actions, "David Barasa", "item-press");
		vi.runAllTimers();
		expect(applied).toEqual([""]);
		searchComboboxInput(actions, "cus_40010000", "none");
		vi.runAllTimers();
		expect(applied).toEqual(["", ""]);
	});
});
