import { describe, expect, it } from "vitest";

import { cloneDraft, jobExportFileName } from "../src/routes/jobs/detail";
import { jobTimeline } from "../src/routes/jobs/job-timeline";
import { relatedRecords } from "../src/routes/jobs/related-records";
import {
	attemptHistory,
	editorHref,
	errorHeadline,
	parseStack,
	parseStackLine,
	readEditorPreference,
} from "../src/routes/jobs/stack-trace";
import type { StackFrame, StackLine } from "../src/routes/jobs/stack-trace";

const frame = (line: StackLine): StackFrame => {
	if (line.kind !== "frame") throw new Error(`not a frame: ${line.text}`);
	return line.frame;
};

describe("parseStackLine", () => {
	it("reads `at fn (path:line:col)`", () => {
		expect(
			frame(
				parseStackLine("    at chargeInvoice (/srv/app/src/billing.ts:42:7)"),
			),
		).toMatchObject({
			fn: "chargeInvoice",
			path: "/srv/app/src/billing.ts",
			line: 42,
			column: 7,
			origin: "app",
		});
	});

	it("reads `at path:line:col` with no function", () => {
		expect(frame(parseStackLine("at /srv/app/worker.js:3:15"))).toMatchObject({
			fn: null,
			path: "/srv/app/worker.js",
			line: 3,
			column: 15,
			origin: "app",
		});
	});

	it("keeps method names with spaces, async and aliases", () => {
		expect(
			frame(
				parseStackLine(
					"    at async Worker.processJob [as process] (/srv/app/dist/worker.js:10:2)",
				),
			),
		).toMatchObject({
			fn: "async Worker.processJob [as process]",
			path: "/srv/app/dist/worker.js",
		});
	});

	it("turns file:// URLs into paths, decoding escapes", () => {
		expect(
			frame(
				parseStackLine("at run (file:///Users/amina/My%20App/job.mjs:8:1)"),
			),
		).toMatchObject({
			path: "/Users/amina/My App/job.mjs",
			line: 8,
			column: 1,
		});
		expect(
			frame(parseStackLine("at file:///C:/work/app/job.mjs:2:9")),
		).toMatchObject({ path: "C:/work/app/job.mjs", line: 2, column: 9 });
	});

	it("reads Windows paths, keeping the drive letter", () => {
		expect(
			frame(
				parseStackLine("    at handler (C:\\work\\app\\src\\job.ts:12:30)"),
			),
		).toMatchObject({
			fn: "handler",
			location: "C:\\work\\app\\src\\job.ts",
			path: "C:/work/app/src/job.ts",
			line: 12,
			column: 30,
		});
	});

	it("marks node: internals as internal with no path", () => {
		for (const raw of [
			"    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
			"    at node:internal/main/run_main_module:28:49",
			"    at Module._compile (internal/modules/cjs/loader.js:999:30)",
			"    at Array.forEach (<anonymous>)",
			"    at async Promise.all (index 0)",
		]) {
			const parsed = frame(parseStackLine(raw));
			expect(parsed.origin, raw).toBe("internal");
			expect(parsed.path, raw).toBeNull();
		}
	});

	it("marks node_modules frames as dependencies", () => {
		expect(
			frame(
				parseStackLine(
					"    at Worker.callProcessJob (/srv/app/node_modules/bullmq/dist/cjs/classes/worker.js:600:16)",
				),
			).origin,
		).toBe("dependency");
	});

	it("leaves non-frame lines as text", () => {
		expect(parseStackLine("TypeError: amount must be positive")).toEqual({
			kind: "text",
			text: "TypeError: amount must be positive",
		});
	});
});

describe("parseStack", () => {
	it("splits the message from the frames and drops blank lines", () => {
		const lines = parseStack(
			"Error: boom\n    at a (/srv/a.js:1:1)\r\n\n    at node:fs:10:2\n",
		);
		expect(lines.map((line) => line.kind)).toEqual(["text", "frame", "frame"]);
	});
});

describe("editorHref", () => {
	const posix = { path: "/srv/app/src/billing.ts", line: 42, column: 7 };

	it("builds a link per editor", () => {
		expect(editorHref("vscode", posix)).toBe(
			"vscode://file/srv/app/src/billing.ts:42:7",
		);
		expect(editorHref("cursor", posix)).toBe(
			"cursor://file/srv/app/src/billing.ts:42:7",
		);
		expect(editorHref("zed", posix)).toBe(
			"zed://file/srv/app/src/billing.ts:42:7",
		);
	});

	it("puts a slash before a Windows drive and escapes spaces and hashes", () => {
		expect(
			editorHref("vscode", {
				path: "C:/My App/#1/job.ts",
				line: 3,
				column: null,
			}),
		).toBe("vscode://file/C:/My%20App/%231/job.ts:3");
	});

	it("refuses frames with no path or line", () => {
		const internal = frame(
			parseStackLine("    at node:internal/main/run_main_module:28:49"),
		);
		expect(editorHref("vscode", internal)).toBeNull();
		expect(
			editorHref("vscode", { path: "/a.js", line: null, column: null }),
		).toBeNull();
	});
});

describe("readEditorPreference", () => {
	it("falls back to VS Code for a missing or unknown value", () => {
		expect(readEditorPreference({ getItem: () => null })).toBe("vscode");
		expect(readEditorPreference({ getItem: () => "emacs" })).toBe("vscode");
		expect(readEditorPreference({ getItem: () => "zed" })).toBe("zed");
	});
});

describe("errorHeadline", () => {
	it("takes the class from the trace and the message from failedReason", () => {
		expect(
			errorHeadline(
				"PaymentDeclinedError: card declined\n    at x (/a.js:1:1)",
				"card declined",
			),
		).toEqual({ name: "PaymentDeclinedError", message: "card declined" });
	});

	it("reads the message from the trace when failedReason is missing", () => {
		expect(errorHeadline("Error: timed out", null)).toEqual({
			name: "Error",
			message: "timed out",
		});
	});

	it("has no class for a sentence or a missing trace", () => {
		expect(
			errorHeadline(null, "Job stalled more than allowable limit"),
		).toEqual({
			name: null,
			message: "Job stalled more than allowable limit",
		});
	});
});

describe("attemptHistory", () => {
	it("lists failed attempts newest first with their traces", () => {
		expect(
			attemptHistory({
				state: "failed",
				attemptsMade: 3,
				stacktrace: ["one", "two", "three"],
			}),
		).toEqual([
			{ number: 3, outcome: "failed", stack: "three" },
			{ number: 2, outcome: "failed", stack: "two" },
			{ number: 1, outcome: "failed", stack: "one" },
		]);
	});

	it("ends a completed job with a success and aligns trimmed traces to the newest", () => {
		expect(
			attemptHistory({
				state: "completed",
				attemptsMade: 4,
				stacktrace: ["c"],
			}),
		).toEqual([
			{ number: 4, outcome: "succeeded", stack: null },
			{ number: 3, outcome: "failed", stack: "c" },
			{ number: 2, outcome: "failed", stack: null },
			{ number: 1, outcome: "failed", stack: null },
		]);
	});

	it("adds the running attempt of an active job", () => {
		expect(
			attemptHistory({ state: "active", attemptsMade: 1, stacktrace: ["a"] }),
		).toEqual([
			{ number: 2, outcome: "running", stack: null },
			{ number: 1, outcome: "failed", stack: "a" },
		]);
	});
});

describe("jobTimeline", () => {
	const base = {
		createdAt: "2026-10-13T10:00:00.000Z",
		processedAt: null,
		finishedAt: null,
		delayMs: null,
		runAt: null,
		attemptsMade: 0,
	};
	const at = (iso: string): number => Date.parse(iso);

	it("shows queued then run for a finished job", () => {
		const timeline = jobTimeline(
			{
				...base,
				state: "completed",
				processedAt: "2026-10-13T10:00:02.000Z",
				finishedAt: "2026-10-13T10:00:05.000Z",
				attemptsMade: 1,
			},
			at("2026-10-13T11:00:00.000Z"),
		);
		expect(timeline.spans).toEqual([
			{
				id: "queued",
				label: "Queued",
				startMs: at("2026-10-13T10:00:00.000Z"),
				endMs: at("2026-10-13T10:00:02.000Z"),
				tone: "neutral",
				open: false,
			},
			{
				id: "run",
				label: "Run",
				startMs: at("2026-10-13T10:00:02.000Z"),
				endMs: at("2026-10-13T10:00:05.000Z"),
				tone: "positive",
				open: false,
			},
		]);
		expect(timeline.endMs).toBe(at("2026-10-13T10:00:05.000Z"));
	});

	it("runs an active job's bar up to now and a delayed job's to its run time", () => {
		const now = at("2026-10-13T10:00:09.000Z");
		const active = jobTimeline(
			{ ...base, state: "active", processedAt: "2026-10-13T10:00:01.000Z" },
			now,
		);
		expect(active.spans.at(-1)).toMatchObject({
			endMs: now,
			open: true,
			tone: "warning",
		});

		const delayed = jobTimeline(
			{
				...base,
				state: "delayed",
				delayMs: 60_000,
				runAt: "2026-10-13T10:01:00.000Z",
			},
			now,
		);
		expect(delayed.spans).toEqual([
			expect.objectContaining({
				id: "delayed",
				endMs: at("2026-10-13T10:01:00.000Z"),
			}),
		]);
	});

	it("ends a job awaiting a retry with its retry delay after the failed attempt", () => {
		const timeline = jobTimeline(
			{
				...base,
				state: "delayed",
				processedAt: "2026-10-13T10:05:00.000Z",
				attemptsMade: 3,
				delayMs: 60_000,
				runAt: "2026-10-13T10:06:00.000Z",
			},
			at("2026-10-13T10:05:30.000Z"),
		);
		expect(
			timeline.spans.map(({ id, label, startMs, endMs, tone, outcome }) => ({
				id,
				label,
				startMs,
				endMs,
				tone,
				outcome,
			})),
		).toEqual([
			{
				id: "queued",
				label: "Queued",
				startMs: at("2026-10-13T10:00:00.000Z"),
				endMs: at("2026-10-13T10:05:00.000Z"),
				tone: "neutral",
				outcome: undefined,
			},
			{
				id: "run",
				label: "Attempt 3",
				startMs: at("2026-10-13T10:05:00.000Z"),
				endMs: at("2026-10-13T10:05:00.000Z"),
				tone: "negative",
				outcome: "Failed",
			},
			{
				id: "retry",
				label: "Retry delay",
				startMs: at("2026-10-13T10:05:00.000Z"),
				endMs: at("2026-10-13T10:06:00.000Z"),
				tone: "neutral",
				outcome: undefined,
			},
		]);
	});
});

describe("relatedRecords", () => {
	const uuid = "01923f3a-7c2e-7000-8000-000000000001";

	it("links prefixed ids anywhere and bare uuids under *_id keys", () => {
		const records = relatedRecords({
			type: "auto_charge",
			data: {
				invoice_id: uuid,
				customer: `cus_${uuid}`,
				items: [{ paymentIntentId: uuid }],
				provider_account_id: uuid,
			},
		});
		expect(
			records.map((record) => [record.objectType, record.id, record.field]),
		).toEqual([
			["invoice", `in_${uuid}`, "data.data.invoice_id"],
			["customer", `cus_${uuid}`, "data.data.customer"],
			["payment_intent", `pi_${uuid}`, "data.data.items[0].paymentIntentId"],
		]);
	});

	it("lists each record once", () => {
		expect(
			relatedRecords({ a: `sub_${uuid}`, b: { subscription_id: uuid } }),
		).toHaveLength(1);
	});

	it("links event and delivery ids, typed objects and object-named keys", () => {
		const records = relatedRecords({
			type: "delivery",
			data: {
				delivery_id: `whd_${uuid}`,
				event_id: `evt_${uuid}`,
				payload: {
					id: "01923f3a-7c2e-7000-8000-000000000002",
					type: "invoice.payment_failed",
					data: {
						object: {
							id: "01923f3a-7c2e-7000-8000-000000000003",
							type: "invoice",
							customer: "01923f3a-7c2e-7000-8000-000000000004",
						},
					},
				},
			},
		});
		expect(
			records.map((record) => [record.objectType, record.to, record.id]),
		).toEqual([
			["webhook_delivery", "/webhook-deliveries/$id", `whd_${uuid}`],
			["event", "/events/$id", `evt_${uuid}`],
			["invoice", "/invoices/$id", "in_01923f3a-7c2e-7000-8000-000000000003"],
			[
				"customer",
				"/customers/$id",
				"cus_01923f3a-7c2e-7000-8000-000000000004",
			],
		]);
	});
});

describe("job export and clone", () => {
	it("names the export after the queue and id, dashing unsafe characters", () => {
		expect(jobExportFileName("senly-payment-process", "repeat:abc:1700")).toBe(
			"job-senly-payment-process-repeat-abc-1700.json",
		);
	});

	it("clones the input and drops absent options", () => {
		expect(
			cloneDraft({
				queue: "senly-invoice-process",
				name: "invoice:finalize",
				data: { type: "finalize", data: { invoice_id: "x" } },
				maxAttempts: 3,
				priority: null,
			}),
		).toEqual({
			queue: "senly-invoice-process",
			name: "invoice:finalize",
			data: { type: "finalize", data: { invoice_id: "x" } },
			attempts: 3,
		});
		expect(
			cloneDraft({
				queue: "q",
				name: "n",
				data: [1],
				maxAttempts: null,
				priority: 2,
			}),
		).toEqual({ queue: "q", name: "n", priority: 2 });
	});
});
