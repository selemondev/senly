import type { HotkeySequence } from "@tanstack/react-hotkeys";
import { describe, expect, it } from "vitest";

import {
	createSequenceGuard,
	findHotkeyConflicts,
} from "../src/shell/action-registry";
import type { StudioAction } from "../src/shell/action-registry";
import { routableNavItems } from "../src/shell/nav";

const action = (
	id: string,
	binding: Pick<StudioAction, "hotkey" | "sequence">,
): StudioAction => ({
	id,
	label: id,
	group: "Test",
	run: () => {},
	...binding,
});

// SAFETY: the guard reads only key, code and the four modifier flags, and
// Node has no KeyboardEvent constructor to build a real one.
const key = (letter: string): KeyboardEvent =>
	({
		key: letter.toLowerCase(),
		code: `Key${letter.toUpperCase()}`,
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
		metaKey: false,
	}) as KeyboardEvent;

describe("findHotkeyConflicts", () => {
	it("reports two actions bound to the same hotkey", () => {
		expect(
			findHotkeyConflicts([
				action("invoice.edit", { hotkey: { key: "E" } }),
				action("customer.edit", { hotkey: { key: "e" } }),
				action("invoice.add_line", { hotkey: { key: "A" } }),
			]),
		).toEqual([["invoice.edit", "customer.edit"]]);
	});

	it("reports two actions bound to the same sequence", () => {
		expect(
			findHotkeyConflicts([
				action("nav.invoices", { sequence: ["G", "I"] }),
				action("nav.customers", { sequence: ["G", "C"] }),
				action("nav.intents", { sequence: ["G", "I"] }),
			]),
		).toEqual([["nav.invoices", "nav.intents"]]);
	});

	it("does not treat a modifier difference as a conflict", () => {
		expect(
			findHotkeyConflicts([
				action("export", { hotkey: { key: "E", mod: true } }),
				action("edit", { hotkey: { key: "E" } }),
				action("theme", { hotkey: { key: "L", mod: true, shift: true } }),
				action("logs", { hotkey: { key: "L", mod: true } }),
			]),
		).toEqual([]);
	});

	it("reports every pair when three actions share one binding", () => {
		expect(
			findHotkeyConflicts([
				action("a", { hotkey: { key: "N" } }),
				action("b", { hotkey: { key: "N" } }),
				action("c", { hotkey: { key: "N" } }),
			]),
		).toEqual([
			["a", "b"],
			["a", "c"],
			["b", "c"],
		]);
	});
});

describe("createSequenceGuard", () => {
	const sequences: HotkeySequence[] = [
		["G", "I"],
		["G", "E"],
	];

	it("claims the key that follows a sequence's first key", () => {
		const guard = createSequenceGuard("linux");
		expect(guard.observe(sequences, key("G"), 0)).toBe(false);
		expect(guard.observe(sequences, key("E"), 200)).toBe(true);
	});

	it("leaves a lone key to its single-key binding, including after a completed sequence", () => {
		const guard = createSequenceGuard("linux");
		expect(guard.observe(sequences, key("E"), 0)).toBe(false);
		guard.observe(sequences, key("G"), 100);
		guard.observe(sequences, key("E"), 200);
		expect(guard.observe(sequences, key("E"), 300)).toBe(false);
	});

	it("releases the next key once the sequence has timed out", () => {
		const guard = createSequenceGuard("linux");
		guard.observe(sequences, key("G"), 0);
		expect(guard.observe(sequences, key("E"), 5000)).toBe(false);
	});

	it("ignores a bare modifier between the steps", () => {
		const guard = createSequenceGuard("linux");
		guard.observe(sequences, key("G"), 0);
		expect(
			guard.observe(
				sequences,
				{ ...key("A"), key: "Shift", code: "ShiftLeft" },
				100,
			),
		).toBe(false);
		expect(guard.observe(sequences, key("E"), 200)).toBe(true);
	});
});

describe("go-to letters", () => {
	it("gives every routable nav item its own letter", () => {
		const letters = routableNavItems().map((item) => item.goKey);
		expect(letters).not.toContain(undefined);
		expect(new Set(letters).size).toBe(letters.length);
	});
});
