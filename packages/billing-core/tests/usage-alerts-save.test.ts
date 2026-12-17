import { describe, expect, it, vi } from "vitest";
import { createActor, waitFor } from "xstate";

import type { UsageAlertsValue } from "../src/usage-alerts";
import {
	type UsageAlertsSavedEvent,
	usageAlertsSaveMachine,
} from "../src/usage-alerts-save";

const before: UsageAlertsValue = { rules: {}, channels: ["email"] };
const after: UsageAlertsValue = {
	rules: { api: { thresholds: [50], custom: null, stopAtLimit: false } },
	channels: ["email"],
};

function start() {
	const actor = createActor(usageAlertsSaveMachine).start();
	const saved: UsageAlertsSavedEvent[] = [];
	actor.on("saved", (event) => saved.push(event));
	return { actor, saved };
}

describe("usageAlertsSaveMachine", () => {
	it("saves, then reports saved with the value and the baseline it started from", async () => {
		const { actor, saved } = start();
		const save = vi.fn(async () => {});
		actor.send({ type: "SAVE", value: after, savedFrom: before, save });
		expect(actor.getSnapshot().value).toBe("saving");
		expect(save).toHaveBeenCalledWith(after);
		await waitFor(actor, (snapshot) => snapshot.value === "saved");
		expect(saved).toEqual([{ type: "saved", value: after, savedFrom: before }]);
	});

	it("reports an error when onSave throws or rejects", async () => {
		const { actor, saved } = start();
		actor.send({
			type: "SAVE",
			value: after,
			savedFrom: before,
			save: () => {
				throw new Error("offline");
			},
		});
		await waitFor(actor, (snapshot) => snapshot.value === "error");
		expect(saved).toEqual([]);
	});

	it("ignores a save that resolves after cancel", async () => {
		const { actor, saved } = start();
		const { promise, resolve } = Promise.withResolvers<void>();
		actor.send({
			type: "SAVE",
			value: after,
			savedFrom: before,
			save: () => promise,
		});
		actor.send({ type: "CANCEL" });
		expect(actor.getSnapshot().value).toBe("idle");
		resolve();
		actor.send({
			type: "SAVE",
			value: before,
			savedFrom: after,
			save: async () => {},
		});
		await waitFor(actor, (snapshot) => snapshot.value === "saved");
		expect(saved).toEqual([{ type: "saved", value: before, savedFrom: after }]);
	});

	it("refuses a second save while one is in flight, and returns to idle on edit", async () => {
		const { actor } = start();
		const save = vi.fn(async () => {});
		actor.send({ type: "SAVE", value: after, savedFrom: before, save });
		actor.send({ type: "SAVE", value: after, savedFrom: before, save });
		actor.send({ type: "EDIT" });
		expect(actor.getSnapshot().value).toBe("saving");
		expect(save).toHaveBeenCalledTimes(1);
		await waitFor(actor, (snapshot) => snapshot.value === "saved");
		actor.send({ type: "EDIT" });
		expect(actor.getSnapshot().value).toBe("idle");
	});
});
