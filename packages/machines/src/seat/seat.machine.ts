import { SeatStatus } from "@senly/shared";
import { setup } from "xstate";

export const seatMachine = setup({
	types: {} as { events: SeatEvent },
}).createMachine({
	id: "subscription_seat",
	initial: SeatStatus.ASSIGNED,
	states: {
		[SeatStatus.ASSIGNED]: {
			on: {
				REVOKE: {
					target: SeatStatus.REVOKED,
					description:
						"the seat is revoked and its subscription item can assign one more seat",
				},
			},
		},
		[SeatStatus.REVOKED]: {
			type: "final",
		},
	},
});

export type SeatEvent = { type: "REVOKE" };
