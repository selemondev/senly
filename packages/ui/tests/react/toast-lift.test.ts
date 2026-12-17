import { describe, expect, it } from "vitest";

import { toastLift } from "../../src/lib/toast-lift";

const deck = { left: 16, right: 374, top: 786, bottom: 828 };
const gap = 16;

describe("toastLift", () => {
	it("keeps the deck at rest when nothing is docked below it", () => {
		expect(toastLift(deck, [], gap)).toBe(0);
	});

	it("lifts the deck to sit one gap above a footer it would cover", () => {
		const footer = { left: 0, right: 390, top: 776, bottom: 820 };
		const lift = toastLift(deck, [footer], gap);
		expect(deck.bottom - lift).toBe(footer.top - gap);
	});

	it("ignores a footer beside the deck", () => {
		const railFooter = { left: 0, right: 256, top: 840, bottom: 884 };
		const wideDeck = { left: 1040, right: 1424, top: 842, bottom: 884 };
		expect(toastLift(wideDeck, [railFooter], gap)).toBe(0);
	});

	it("ignores a footer that sits above the deck", () => {
		const dialogFooter = { left: 16, right: 374, top: 500, bottom: 540 };
		expect(toastLift(deck, [dialogFooter], gap)).toBe(0);
	});

	it("clears a second obstacle the lifted deck would land on", () => {
		const bar = { left: 60, right: 330, top: 780, bottom: 824 };
		const footer = { left: 0, right: 390, top: 700, bottom: 760 };
		const lift = toastLift(deck, [footer, bar], gap);
		expect(deck.bottom - lift).toBe(footer.top - gap);
	});

	it("ignores a hidden obstacle with an empty box", () => {
		const hidden = { left: 100, right: 100, top: 800, bottom: 800 };
		expect(toastLift(deck, [hidden], gap)).toBe(0);
	});

	it.each([Number.NaN, Number.POSITIVE_INFINITY])(
		"keeps the deck at rest when the gap is %s",
		(badGap) => {
			const footer = { left: 0, right: 390, top: 776, bottom: 820 };
			expect(toastLift(deck, [footer], badGap)).toBe(0);
		},
	);

	it("skips an obstacle with a non-finite edge and still clears the rest", () => {
		const runaway = {
			left: 0,
			right: 390,
			top: Number.NEGATIVE_INFINITY,
			bottom: 820,
		};
		const footer = { left: 0, right: 390, top: 776, bottom: 820 };
		const lift = toastLift(deck, [runaway, footer], gap);
		expect(deck.bottom - lift).toBe(footer.top - gap);
	});
});
