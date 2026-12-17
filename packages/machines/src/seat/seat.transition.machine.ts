import type { SeatStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { SeatEvent } from "./seat.machine";
import { seatMachine } from "./seat.machine";

export const seatLifecycle = defineLifecycle<SeatStatus, SeatEvent>({
	machine: seatMachine,
	name: "subscription seat",
	subject: "a seat",
});

export const transitionSeat = seatLifecycle.transition;

export const canTransitionSeat = seatLifecycle.can;
