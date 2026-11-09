import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import {
	writeDialogMachine,
	writeDialogState,
} from "../src/components/write-dialog-machine";
import type { WriteDialogEvent } from "../src/components/write-dialog-machine";

const EFFECTS = [
	"resetRequests",
	"seed",
	"resume",
	"clearForm",
	"clearErrors",
	"close",
] as const;

type Effect = (typeof EFFECTS)[number];

const start = (subject: string | null = null, seeded = false) => {
	const effects: Effect[] = [];
	const record = (name: Effect) => () => {
		effects.push(name);
	};
	const actor = createActor(
		writeDialogMachine.provide({
			actions: {
				resetRequests: record("resetRequests"),
				seed: record("seed"),
				resume: record("resume"),
				clearForm: record("clearForm"),
				clearErrors: record("clearErrors"),
				close: record("close"),
			},
		}),
		{ input: { subject, seeded } },
	).start();
	const send = (...events: WriteDialogEvent[]): Effect[] => {
		effects.length = 0;
		for (const event of events) actor.send(event);
		return [...effects];
	};
	const state = () => writeDialogState(actor.getSnapshot());
	const key = () => actor.getSnapshot().context.idempotencyKey;
	return { send, state, key };
};

const OPEN = { type: "OPENED", subject: null } as const;

describe("write dialog machine", () => {
	it("starts closed and opens into editing with a fresh request, key and form", () => {
		const dialog = start();
		const before = dialog.key();
		expect(dialog.state()).toBe("closed");
		expect(dialog.send(OPEN)).toEqual(["resetRequests", "clearErrors", "seed"]);
		expect(dialog.state()).toBe("editing");
		expect(dialog.key()).not.toBe(before);
	});

	it("closes a clean form without asking", () => {
		const dialog = start();
		dialog.send(OPEN);
		expect(dialog.send({ type: "CLOSE", dirty: false })).toEqual([
			"clearErrors",
			"close",
		]);
		expect(dialog.state()).toBe("closed");
	});

	it("asks before closing a dirty form, then keeps editing or discards", () => {
		const dialog = start();
		dialog.send(OPEN);
		expect(dialog.send({ type: "CLOSE", dirty: true })).toEqual([]);
		expect(dialog.state()).toBe("confirmingDiscard");
		dialog.send({ type: "KEEP_EDITING" });
		expect(dialog.state()).toBe("editing");

		dialog.send({ type: "CLOSE", dirty: true });
		const before = dialog.key();
		expect(dialog.send({ type: "DISCARD" })).toEqual([
			"clearForm",
			"clearErrors",
			"close",
		]);
		expect(dialog.state()).toBe("closed");
		expect(dialog.key()).not.toBe(before);
	});

	it("returns to the failed form when the discard prompt is dismissed", () => {
		const dialog = start();
		dialog.send(OPEN, { type: "SUBMIT" }, { type: "FAIL", freshKey: false });
		expect(dialog.state()).toBe("failed");
		dialog.send({ type: "CLOSE", dirty: true }, { type: "KEEP_EDITING" });
		expect(dialog.state()).toBe("failed");
		expect(dialog.send({ type: "DISMISS_FAILURE" })).toEqual(["resetRequests"]);
		expect(dialog.state()).toBe("editing");
	});

	it("ignores DISMISS_FAILURE while nothing failed", () => {
		const dialog = start();
		dialog.send(OPEN);
		expect(dialog.send({ type: "DISMISS_FAILURE" })).toEqual([]);
		expect(dialog.state()).toBe("editing");
	});

	it("rotates the idempotency key on every edit", () => {
		const dialog = start();
		dialog.send(OPEN);
		const before = dialog.key();
		dialog.send({ type: "EDIT" });
		expect(dialog.key()).not.toBe(before);
		expect(dialog.state()).toBe("editing");
	});

	it("closes and clears the form when the write succeeds while shown", () => {
		const dialog = start();
		const landed: string[] = [];
		dialog.send(OPEN, { type: "SUBMIT" });
		expect(dialog.state()).toBe("submitting");
		const before = dialog.key();
		expect(
			dialog.send({ type: "SUCCEED", shown: () => landed.push("navigate") }),
		).toEqual(["clearForm", "close"]);
		expect(landed).toEqual(["navigate"]);
		expect(dialog.state()).toBe("closed");
		expect(dialog.key()).not.toBe(before);
	});

	it("closes a seeded form without clearing it when the write succeeds while shown", () => {
		const dialog = start(null, true);
		const landed: string[] = [];
		dialog.send(OPEN, { type: "SUBMIT" });
		expect(
			dialog.send({ type: "SUCCEED", shown: () => landed.push("navigate") }),
		).toEqual(["close"]);
		expect(landed).toEqual(["navigate"]);
		expect(dialog.state()).toBe("closed");
		expect(dialog.send(OPEN)).toEqual(["resetRequests", "clearErrors", "seed"]);
	});

	it("keeps the key after a failure unless the failure asks for a fresh one", () => {
		const dialog = start();
		dialog.send(OPEN, { type: "SUBMIT" });
		const before = dialog.key();
		dialog.send({ type: "FAIL", freshKey: false });
		expect(dialog.key()).toBe(before);
		dialog.send({ type: "SUBMIT" }, { type: "FAIL", freshKey: true });
		expect(dialog.key()).not.toBe(before);
		expect(dialog.state()).toBe("failed");
	});

	it("runs the failure's shown callback only while the dialog is shown", () => {
		const dialog = start();
		const calls: string[] = [];
		dialog.send(OPEN, { type: "SUBMIT" });
		dialog.send({
			type: "FAIL",
			freshKey: false,
			shown: () => calls.push("a"),
		});
		dialog.send({ type: "SUBMIT" }, { type: "CLOSE", dirty: true });
		dialog.send({
			type: "FAIL",
			freshKey: false,
			shown: () => calls.push("b"),
		});
		expect(calls).toEqual(["a"]);
	});

	it("closes without a discard prompt while a write runs and finishes it in the background", () => {
		const dialog = start();
		dialog.send(OPEN, { type: "SUBMIT" });
		expect(dialog.send({ type: "CLOSE", dirty: true })).toEqual(["close"]);
		expect(dialog.state()).toBe("background");
		expect(dialog.send({ type: "SUCCEED" })).toEqual(["clearForm"]);
		expect(dialog.state()).toBe("closed");
	});

	it("drops a background failure and keeps the form for the next open", () => {
		const dialog = start();
		dialog.send(OPEN, { type: "SUBMIT" }, { type: "CLOSED" });
		expect(dialog.state()).toBe("background");
		expect(dialog.send({ type: "FAIL", freshKey: false })).toEqual([]);
		expect(dialog.state()).toBe("closed");
	});

	it("does not run the success callback when the write finishes after the dialog closed", () => {
		const dialog = start();
		const landed: string[] = [];
		dialog.send(OPEN, { type: "SUBMIT" }, { type: "CLOSE", dirty: true });
		dialog.send({ type: "SUCCEED", shown: () => landed.push("navigate") });
		expect(landed).toEqual([]);
		expect(dialog.state()).toBe("closed");
	});

	it("resumes the running write when reopened for the same subject", () => {
		const dialog = start("line_a");
		dialog.send(
			{ type: "OPENED", subject: "line_a" },
			{ type: "SUBMIT" },
			{ type: "CLOSED" },
		);
		expect(dialog.send({ type: "OPENED", subject: "line_a" })).toEqual([
			"resume",
		]);
		expect(dialog.state()).toBe("submitting");
	});

	it("waits for another subject's write before the form unlocks", () => {
		const dialog = start("line_a");
		dialog.send(
			{ type: "OPENED", subject: "line_a" },
			{ type: "SUBMIT" },
			{ type: "CLOSED" },
		);
		expect(dialog.send({ type: "OPENED", subject: "line_b" })).toEqual([
			"clearErrors",
			"seed",
		]);
		expect(dialog.state()).toBe("waiting");
		expect(dialog.send({ type: "SUCCEED" })).toEqual([]);
		expect(dialog.state()).toBe("editing");
	});

	it("goes back to the background when a waiting dialog closes", () => {
		const dialog = start("line_a");
		dialog.send(
			{ type: "OPENED", subject: "line_a" },
			{ type: "SUBMIT" },
			{ type: "CLOSED" },
			{ type: "OPENED", subject: "line_b" },
		);
		expect(dialog.send({ type: "CLOSE", dirty: true })).toEqual(["close"]);
		expect(dialog.state()).toBe("background");
	});

	it("ignores a submit while one is running and an open while open", () => {
		const dialog = start();
		dialog.send(OPEN, { type: "SUBMIT" });
		expect(dialog.send({ type: "SUBMIT" }, OPEN)).toEqual([]);
		expect(dialog.state()).toBe("submitting");
	});

	it("closes from any open state when the parent closes it", () => {
		for (const setup of [
			[OPEN],
			[OPEN, { type: "SUBMIT" }, { type: "FAIL", freshKey: false }],
			[OPEN, { type: "CLOSE", dirty: true }],
		] satisfies WriteDialogEvent[][]) {
			const dialog = start();
			dialog.send(...setup);
			expect(dialog.send({ type: "CLOSED" })).toEqual([]);
			expect(dialog.state()).toBe("closed");
		}
	});
});
