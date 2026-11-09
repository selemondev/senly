import { SeatStatus } from "@senly/shared";
import { setup } from "xstate";

export const seatMachine = setup({
	types: {} as { events: SeatEvent },
}).createMachine({
	id: "seat",
	initial: SeatStatus.ASSIGNED,
	states: {
		[SeatStatus.ASSIGNED]: {
			on: {
				REVOKE: SeatStatus.REVOKED,
			},
		},
		[SeatStatus.REVOKED]: {
			type: "final",
		},
	},
});

export type SeatEvent = { type: "REVOKE" };
