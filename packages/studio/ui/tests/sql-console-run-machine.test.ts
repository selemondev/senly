import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActor } from "xstate";

import type {
	QueryRequest,
	WritePreview,
} from "../../src/lanes/database/contract";
import { DatabaseLaneError } from "../src/lib/database-client";
import {
	consoleRunMachine,
	consoleRunPendingShown,
	consoleRunRunning,
	PENDING_DELAY_MS,
	PENDING_HOLD_MS,
} from "../src/routes/database/console/run-machine";

const PREVIEW: WritePreview = {
	statements: [
		{
			index: 0,
			kind: "update",
			tables: ["customers"],
			sql: "update customers set tier = 'gold' where id = 1",
		},
	],
	token: "wrt_0123456789abcdef0123456789abcdef",
	expiresAt: 1_789_000_000_000,
};

const WRITE_SQL = "update customers set tier = 'gold' where id = 1";

const start = () => {
	const sent: QueryRequest[] = [];
	const cancels: string[] = [];
	const prompts = vi.fn();
	const actor = createActor(
		consoleRunMachine.provide({
			actions: {
				promptForQuery: prompts,
				sendRun: ({ context }) => {
					if (context.request !== null) sent.push(context.request);
				},
				sendCancel: ({ context }) => {
					if (context.request !== null) cancels.push(context.request.runId);
				},
			},
		}),
	);
	actor.start();
	const view = () => {
		const snapshot = actor.getSnapshot();
		return {
			run: snapshot.value,
			running: consoleRunRunning(snapshot),
			shown: consoleRunPendingShown(snapshot),
			canCancel: snapshot.can({ type: "CANCEL" }),
			context: snapshot.context,
		};
	};
	return { actor, sent, cancels, prompts, view };
};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("the console run machine", () => {
	it("starts idle with nothing shown", () => {
		const { view } = start();
		expect(view().run).toEqual({ run: "idle", pending: "hidden" });
		expect(view().canCancel).toBe(false);
	});

	it("sends one trimmed run with a fresh run id", () => {
		const { actor, sent, view } = start();
		actor.send({ type: "RUN", sql: "  select 1  " });

		expect(view().run).toEqual({
			run: { running: "active" },
			pending: "delaying",
		});
		expect(sent).toHaveLength(1);
		expect(sent[0]?.sql).toBe("select 1");
		expect(sent[0]?.runId).toMatch(/^[0-9a-f-]{36}$/);
		expect(sent[0]?.confirmationToken).toBeUndefined();
		expect(view().context.startedAt).toBe(Date.now());
	});

	it("ignores a second RUN while a run is in flight", () => {
		const { actor, sent, view } = start();
		actor.send({ type: "RUN", sql: "select 1" });
		const first = view().context.request;
		actor.send({ type: "RUN", sql: "select 2" });
		actor.send({ type: "RUN", sql: "" });

		expect(sent).toHaveLength(1);
		expect(view().context.request).toBe(first);
	});

	it("prompts for a query instead of running blank SQL", () => {
		const { actor, sent, prompts, view } = start();
		actor.send({ type: "RUN", sql: "  \n " });

		expect(prompts).toHaveBeenCalledTimes(1);
		expect(sent).toHaveLength(0);
		expect(view().run).toEqual({ run: "idle", pending: "hidden" });
	});

	it("returns to idle when the run succeeds", () => {
		const { actor, view } = start();
		actor.send({ type: "RUN", sql: "select 1" });
		actor.send({ type: "SUCCEEDED" });

		expect(view().run).toEqual({ run: "idle", pending: "hidden" });
		expect(view().context.error).toBe(null);
	});

	it("keeps a failure until the next run starts", () => {
		const { actor, prompts, view } = start();
		const error = new Error("relation does not exist");
		actor.send({ type: "RUN", sql: "select * from nowhere" });
		actor.send({ type: "FAILED", error, preview: null });

		expect(view().run).toEqual({ run: "failed", pending: "hidden" });
		expect(view().context.error).toBe(error);

		actor.send({ type: "RUN", sql: "" });
		expect(prompts).toHaveBeenCalledTimes(1);
		expect(view().context.error).toBe(error);

		actor.send({ type: "RUN", sql: "select 1" });
		expect(view().running).toBe(true);
		expect(view().context.error).toBe(null);
	});
});

describe("the console run's pending display", () => {
	it("never shows a run that settles within the show delay", () => {
		const { actor, view } = start();
		actor.send({ type: "RUN", sql: "select 1" });
		vi.advanceTimersByTime(PENDING_DELAY_MS - 1);
		actor.send({ type: "SUCCEEDED" });
		vi.advanceTimersByTime(PENDING_DELAY_MS);

		expect(view().shown).toBe(false);
	});

	it("shows at the delay and holds for the minimum after a quick finish", () => {
		const { actor, view } = start();
		actor.send({ type: "RUN", sql: "select 1" });
		vi.advanceTimersByTime(PENDING_DELAY_MS - 1);
		expect(view().shown).toBe(false);
		vi.advanceTimersByTime(1);
		expect(view().shown).toBe(true);

		vi.advanceTimersByTime(100);
		actor.send({ type: "SUCCEEDED" });
		expect(view().shown).toBe(true);
		vi.advanceTimersByTime(PENDING_HOLD_MS - 101);
		expect(view().shown).toBe(true);
		vi.advanceTimersByTime(1);
		expect(view().shown).toBe(false);
	});

	it("hides at once when the run outlasts the minimum hold", () => {
		const { actor, view } = start();
		actor.send({ type: "RUN", sql: "select pg_sleep(2)" });
		vi.advanceTimersByTime(PENDING_DELAY_MS + PENDING_HOLD_MS + 500);
		expect(view().shown).toBe(true);
		actor.send({ type: "SUCCEEDED" });
		expect(view().shown).toBe(false);
	});

	it("stays shown when a new run starts during the hold", () => {
		const { actor, view } = start();
		actor.send({ type: "RUN", sql: "select 1" });
		vi.advanceTimersByTime(PENDING_DELAY_MS + 50);
		actor.send({ type: "SUCCEEDED" });
		actor.send({ type: "RUN", sql: "select 2" });
		vi.advanceTimersByTime(PENDING_HOLD_MS);
		expect(view().shown).toBe(true);
		actor.send({ type: "SUCCEEDED" });
		expect(view().shown).toBe(false);
	});

	it("restarts the show delay for a run started after a hidden one", () => {
		const { actor, view } = start();
		actor.send({ type: "RUN", sql: "select 1" });
		vi.advanceTimersByTime(200);
		actor.send({ type: "SUCCEEDED" });
		actor.send({ type: "RUN", sql: "select 2" });
		vi.advanceTimersByTime(200);
		expect(view().shown).toBe(false);
		vi.advanceTimersByTime(PENDING_DELAY_MS - 200);
		expect(view().shown).toBe(true);
	});
});

describe("canceling a console run", () => {
	it("accepts CANCEL only once the pending display shows", () => {
		const { actor, cancels, view } = start();
		actor.send({ type: "RUN", sql: "select pg_sleep(5)" });
		expect(view().canCancel).toBe(false);
		actor.send({ type: "CANCEL" });
		expect(cancels).toHaveLength(0);
		expect(view().run).toEqual({
			run: { running: "active" },
			pending: "delaying",
		});

		vi.advanceTimersByTime(PENDING_DELAY_MS);
		expect(view().canCancel).toBe(true);
		actor.send({ type: "CANCEL" });

		expect(cancels).toEqual([view().context.request?.runId]);
		expect(view().run).toMatchObject({ run: { running: "canceling" } });
		expect(view().context.cancel).toBe("requested");
	});

	it("waits for the run to end after the cancel is accepted", () => {
		const { actor, cancels, view } = start();
		actor.send({ type: "RUN", sql: "select pg_sleep(5)" });
		vi.advanceTimersByTime(PENDING_DELAY_MS);
		actor.send({ type: "CANCEL" });
		actor.send({ type: "CANCEL_SETTLED", cancelled: true });

		expect(view().run).toMatchObject({ run: { running: "canceling" } });
		expect(view().canCancel).toBe(false);
		actor.send({ type: "CANCEL" });
		expect(cancels).toHaveLength(1);

		actor.send({
			type: "FAILED",
			error: new DatabaseLaneError("cancelled", "the run was cancelled", 409),
			preview: null,
		});
		expect(view().run).toEqual({ run: "failed", pending: { shown: "held" } });
		expect(view().context.cancel).toBe("requested");
	});

	it("returns to running when the run had nothing to cancel", () => {
		const { actor, view } = start();
		actor.send({ type: "RUN", sql: "select pg_sleep(5)" });
		vi.advanceTimersByTime(PENDING_DELAY_MS);
		actor.send({ type: "CANCEL" });
		actor.send({ type: "CANCEL_SETTLED", cancelled: false });

		expect(view().run).toMatchObject({ run: { running: "active" } });
		expect(view().context.cancel).toBe("none");
	});

	it("flags a failed cancel and lets the user try again", () => {
		const { actor, cancels, view } = start();
		actor.send({ type: "RUN", sql: "select pg_sleep(5)" });
		vi.advanceTimersByTime(PENDING_DELAY_MS);
		actor.send({ type: "CANCEL" });
		actor.send({ type: "CANCEL_FAILED" });

		expect(view().run).toMatchObject({ run: { running: "active" } });
		expect(view().context.cancel).toBe("failed");
		expect(view().canCancel).toBe(true);

		actor.send({ type: "CANCEL" });
		expect(cancels).toHaveLength(2);
		expect(view().context.cancel).toBe("requested");
	});

	it("ignores cancel outcomes outside a cancel", () => {
		const { actor, view } = start();
		actor.send({ type: "RUN", sql: "select pg_sleep(5)" });
		actor.send({ type: "CANCEL_FAILED" });
		actor.send({ type: "CANCEL_SETTLED", cancelled: false });

		expect(view().run).toMatchObject({ run: { running: "active" } });
		expect(view().context.cancel).toBe("none");
	});

	it("sends nothing for CANCEL when no run is in flight", () => {
		const { actor, cancels, view } = start();
		actor.send({ type: "CANCEL" });
		expect(view().run).toEqual({ run: "idle", pending: "hidden" });

		actor.send({ type: "RUN", sql: "select 1" });
		vi.advanceTimersByTime(PENDING_DELAY_MS + 50);
		actor.send({ type: "SUCCEEDED" });
		expect(view().shown).toBe(true);
		expect(view().canCancel).toBe(false);
		actor.send({ type: "CANCEL" });

		expect(cancels).toHaveLength(0);
		expect(view().run).toEqual({
			run: "idle",
			pending: { shown: "held" },
		});
	});

	it("clears the cancel status when the next run starts", () => {
		const { actor, view } = start();
		actor.send({ type: "RUN", sql: "select pg_sleep(5)" });
		vi.advanceTimersByTime(PENDING_DELAY_MS);
		actor.send({ type: "CANCEL" });
		actor.send({ type: "CANCEL_FAILED" });
		actor.send({ type: "SUCCEEDED" });
		expect(view().context.cancel).toBe("failed");

		actor.send({ type: "RUN", sql: "select 1" });
		expect(view().context.cancel).toBe("none");
	});
});

describe("confirming a console write", () => {
	const reachConfirming = () => {
		const machine = start();
		machine.actor.send({ type: "RUN", sql: ` ${WRITE_SQL} ` });
		machine.actor.send({
			type: "FAILED",
			error: new DatabaseLaneError(
				"confirmation_required",
				"confirm these statements",
				409,
				PREVIEW,
			),
			preview: PREVIEW,
		});
		return machine;
	};

	it("holds the preview for the SQL that asked for it", () => {
		const { view } = reachConfirming();

		expect(view().run).toEqual({ run: "confirming", pending: "hidden" });
		expect(view().context.confirming).toEqual({
			sql: WRITE_SQL,
			preview: PREVIEW,
		});
		expect(view().context.error).toBe(null);
	});

	it("ignores RUN and CANCEL while the preview is open", () => {
		const { actor, sent, cancels, view } = reachConfirming();
		actor.send({ type: "RUN", sql: "select 1" });
		actor.send({ type: "CANCEL" });

		expect(sent).toHaveLength(1);
		expect(cancels).toHaveLength(0);
		expect(view().run).toMatchObject({ run: "confirming" });
	});

	it("runs the same SQL with the preview token on CONFIRM", () => {
		const { actor, sent, view } = reachConfirming();
		actor.send({ type: "CONFIRM" });

		expect(view().run).toMatchObject({ run: { running: "active" } });
		expect(view().context.confirming).toBe(null);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toMatchObject({
			sql: WRITE_SQL,
			confirmationToken: PREVIEW.token,
		});
		expect(sent[1]?.runId).not.toBe(sent[0]?.runId);
	});

	it("closes without running on DISMISS", () => {
		const { actor, sent, view } = reachConfirming();
		actor.send({ type: "DISMISS" });

		expect(view().run).toEqual({ run: "idle", pending: "hidden" });
		expect(view().context.confirming).toBe(null);
		expect(sent).toHaveLength(1);
	});

	it.each(["schema_drift", "confirmation_expired"] as const)(
		"shows a %s rejection of the confirmed run as a failure",
		(code) => {
			const { actor, view } = reachConfirming();
			actor.send({ type: "CONFIRM" });
			const error = new DatabaseLaneError(code, "the preview went stale", 409);
			actor.send({ type: "FAILED", error, preview: null });

			expect(view().run).toMatchObject({ run: "failed" });
			expect(view().context.confirming).toBe(null);
			expect(view().context.error).toBe(error);
		},
	);

	it("reopens the preview when the confirmed run asks again", () => {
		const { actor, view } = reachConfirming();
		actor.send({ type: "CONFIRM" });
		actor.send({
			type: "FAILED",
			error: new DatabaseLaneError(
				"confirmation_required",
				"confirm these statements",
				409,
				PREVIEW,
			),
			preview: PREVIEW,
		});

		expect(view().run).toMatchObject({ run: "confirming" });
		expect(view().context.confirming?.sql).toBe(WRITE_SQL);
	});
});
