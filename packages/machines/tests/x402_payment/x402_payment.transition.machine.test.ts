import { describe, expect, it } from "vitest";

import {
	X402_PAYMENT_STATES,
	type X402PaymentEvent,
	type X402PaymentState,
} from "../../src/x402_payment/x402_payment.machine.js";
import {
	canTransitionX402Payment,
	transitionX402Payment,
	x402PaymentInsertState,
	x402PaymentLifecycle,
} from "../../src/x402_payment/x402_payment.transition.machine.js";

const EVENTS = [
	"CLAIM",
	"RELEASE",
	"REQUEST_SETTLE",
	"DELIVER",
	"UNCONFIRM",
	"SETTLED_UNDELIVERED",
	"VOID",
	"LOSE",
] as const satisfies readonly X402PaymentEvent["type"][];

type EventType = (typeof EVENTS)[number];

const MOVES: Record<
	X402PaymentState,
	Partial<Record<EventType, X402PaymentState>>
> = {
	VERIFIED: {
		CLAIM: "CLAIMED",
		SETTLED_UNDELIVERED: "UNDELIVERED",
		VOID: "VOIDED",
	},
	CLAIMED: {
		RELEASE: "VERIFIED",
		REQUEST_SETTLE: "SETTLING",
		SETTLED_UNDELIVERED: "UNDELIVERED",
		VOID: "VOIDED",
	},
	SETTLING: {
		DELIVER: "DELIVERED",
		UNCONFIRM: "UNCONFIRMED",
		SETTLED_UNDELIVERED: "UNDELIVERED",
		VOID: "VOIDED",
	},
	UNCONFIRMED: {
		CLAIM: "CLAIMED",
		SETTLED_UNDELIVERED: "UNDELIVERED",
		VOID: "VOIDED",
	},
	DELIVERED: { LOSE: "DELIVERY_LOST" },
	VOIDED: { SETTLED_UNDELIVERED: "UNDELIVERED" },
	UNDELIVERED: {},
	DELIVERY_LOST: { SETTLED_UNDELIVERED: "UNDELIVERED" },
};

const pairs = X402_PAYMENT_STATES.flatMap((state) =>
	EVENTS.map((type) => [state, type, MOVES[state][type] ?? null] as const),
);

describe("x402PaymentLifecycle", () => {
	it("covers every state and event of the machine", () => {
		expect([...x402PaymentLifecycle.statuses].sort()).toEqual(
			[...X402_PAYMENT_STATES].sort(),
		);
		const graphEvents = new Set(
			x402PaymentLifecycle
				.graph()
				.states.flatMap((state) => state.on.map((edge) => edge.event)),
		);
		expect([...graphEvents].sort()).toEqual([...EVENTS].sort());
	});

	it.each(pairs)("%s on %s moves to %s", (from, type, to) => {
		if (to === null) {
			expect(canTransitionX402Payment(from, { type })).toBe(false);
			expect(() => transitionX402Payment(from, { type })).toThrow(
				expect.objectContaining({ errorCode: "INVALID_STATUS_TRANSITION" }),
			);
			return;
		}
		expect(canTransitionX402Payment(from, { type })).toBe(true);
		expect(transitionX402Payment(from, { type })).toBe(to);
	});

	it("moves a voided payment to UNDELIVERED when its transfer settles late", () => {
		expect(
			transitionX402Payment("VOIDED", { type: "SETTLED_UNDELIVERED" }),
		).toBe("UNDELIVERED");
	});

	it("moves a lost delivery to UNDELIVERED when its transfer lands again after a reorg", () => {
		expect(
			transitionX402Payment("DELIVERY_LOST", { type: "SETTLED_UNDELIVERED" }),
		).toBe("UNDELIVERED");
	});

	it("allows SETTLED_UNDELIVERED from every state that is not delivered or undelivered", () => {
		expect(
			x402PaymentLifecycle.sources({ type: "SETTLED_UNDELIVERED" }),
		).toEqual([
			"VERIFIED",
			"CLAIMED",
			"SETTLING",
			"UNCONFIRMED",
			"VOIDED",
			"DELIVERY_LOST",
		]);
	});

	it("saves a new payment as VERIFIED", () => {
		expect(x402PaymentInsertState.SAVE).toBe("VERIFIED");
		expect(x402PaymentLifecycle.graph().createdIn).toEqual(["VERIFIED"]);
	});
});
