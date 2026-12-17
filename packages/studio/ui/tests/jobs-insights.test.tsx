import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ErrorTrend } from "../src/routes/jobs/errors";
import {
	errorGroupRunsSearch,
	failedRunsSearch,
	failureRate,
	formatRate,
	jobNameSearchWords,
	messageSearchWords,
} from "../src/routes/jobs/insights";

describe("messageSearchWords", () => {
	it("keeps plain words and drops masked tokens, numbers and short words", () => {
		expect(
			messageSearchWords("Payment <id> failed: card declined (code {n}) to it"),
		).toBe("Payment failed card declined code");
	});

	it("never forms a field:value token", () => {
		expect(messageSearchWords("status:failed amount:<n>")).toBe("");
	});

	it("caps the words so a long message still matches", () => {
		expect(
			messageSearchWords("one two three four five six seven eight nine"),
		).toBe("one two three four five");
	});

	it("keeps a repeated word once", () => {
		expect(
			messageSearchWords("HTTP 502: 502 Bad Gateway 502 Bad Gateway nginx"),
		).toBe("HTTP Bad Gateway nginx");
	});
});

describe("jobNameSearchWords", () => {
	it("splits a name on its separators and drops masked ids", () => {
		expect(jobNameSearchWords("payment:initiate:DARAJA")).toBe(
			"payment initiate DARAJA",
		);
		expect(jobNameSearchWords("webhook:deliver:evt_<id>")).toBe(
			"webhook deliver",
		);
	});
});

describe("errorGroupRunsSearch", () => {
	const from = "2026-10-12T18:00:00.000Z";

	it("narrows to the window, the only queue and the message words", () => {
		expect(
			errorGroupRunsSearch(
				{
					message: "Invoice <id> not found",
					queues: ["senly-invoice-process"],
					names: ["finalize", "send"],
				},
				from,
			),
		).toEqual({
			state: "failed",
			from,
			queue: "senly-invoice-process",
			q: "Invoice not found",
		});
	});

	it("falls back to the job name when the message is all masked", () => {
		expect(
			errorGroupRunsSearch(
				{ message: "<id> <n>", queues: ["a", "b"], names: ["plugin:sync"] },
				from,
			),
		).toEqual({ state: "failed", from, q: "plugin sync" });
	});

	it("leaves out empty words", () => {
		expect(failedRunsSearch("q", "", from)).toEqual({
			state: "failed",
			from,
			queue: "q",
		});
	});
});

describe("failure rate", () => {
	it("is null when nothing finished", () => {
		expect(failureRate(0, 0)).toBeNull();
		expect(formatRate(null)).toBe("—");
		expect(formatRate(failureRate(1, 8))).toBe("12.5%");
	});
});

describe("ErrorTrend", () => {
	it("draws one bar per hour, scaled to the busiest hour", () => {
		const hourly = Array.from({ length: 24 }, (_, hour) =>
			hour === 23 ? 4 : hour === 0 ? 1 : 0,
		);
		const markup = renderToStaticMarkup(<ErrorTrend hourly={hourly} />);
		expect(markup.match(/<rect/g)).toHaveLength(24);
		expect(markup.match(/data-quiet="true"/g)).toHaveLength(22);
		expect(markup).toContain('height="16"');
		expect(markup).toContain("at most 4 failures in one hour");
	});
});
