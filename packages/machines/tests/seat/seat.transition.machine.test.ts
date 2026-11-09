import { SeatStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionSeat,
	seatLifecycle,
	transitionSeat,
} from "../../src/seat/seat.transition.machine.js";

describe("seatLifecycle", () => {
	it("revokes an assigned seat", () => {
		expect(transitionSeat(SeatStatus.ASSIGNED, { type: "REVOKE" })).toBe(
			SeatStatus.REVOKED,
		);
		expect(seatLifecycle.sources({ type: "REVOKE" })).toEqual([
			SeatStatus.ASSIGNED,
		]);
	});

	it("treats REVOKED as final", () => {
		expect(canTransitionSeat(SeatStatus.REVOKED, { type: "REVOKE" })).toBe(
			false,
		);
		expect(
			seatLifecycle
				.graph()
				.states.filter((state) => state.final)
				.map((state) => state.status),
		).toEqual([SeatStatus.REVOKED]);
	});
});
