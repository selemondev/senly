import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TEST_CLOCK_TIMELINE_LIMIT } from "../../src/lanes/domain/contract";
import type {
	EventSummary,
	TestClockFailure,
	TestClockSummary,
} from "../../src/lanes/domain/contract";
import { TimelineCard } from "../src/components/related-cards";
import {
	AdvanceCard,
	AdvanceFailureAlert,
} from "../src/routes/test-clocks/advance-card";

const ADVANCING: TestClockSummary = {
	id: "clock_0199a0a0-0000-7000-8000-000000000070",
	name: "Renewals",
	frozenTime: "2026-01-01T00:00:00.000Z",
	status: "ADVANCING",
	advanceTarget: "2026-02-01T00:00:00.000Z",
	failure: null,
	createdAt: "2026-09-01T00:00:00.000Z",
};

const SUBSCRIPTION_ID = "sub_0199a0a0-0000-7000-8000-000000000074";

const FAILURE: TestClockFailure = {
	code: "TEST_CLOCK_ADVANCE_FAILED",
	message:
		"The test clock stopped at an event that failed. See the cause, fix it, and advance again to resume.",
	context: {
		failed_at: 1_769_904_000,
		event: { type: "renewal", id: SUBSCRIPTION_ID },
		cause: {
			code: "PAYMENT_PROVIDER_UNAVAILABLE",
			message: "Daraja did not answer the STK push.",
		},
	},
};

/** React escapes apostrophes, so the markup is read back unescaped and the copy can be quoted as written. */
const render = (element: ReactElement): string => {
	const router = createRouter({
		routeTree: createRootRoute(),
		history: createMemoryHistory(),
	});
	return renderToStaticMarkup(
		<RouterContextProvider router={router}>
			<QueryClientProvider client={new QueryClient()}>
				{element}
			</QueryClientProvider>
		</RouterContextProvider>,
	).replaceAll("&#x27;", "'");
};

describe("advance card", () => {
	it("keeps the status region outside the busy controls, so the change is announced", () => {
		const markup = render(
			// SAFETY: rendering never calls the client; the mutation only runs on a click.
			<AdvanceCard
				client={{ id: "test" } as never}
				clock={ADVANCING}
				readOnly={false}
			/>,
		);
		const status = markup.indexOf('role="status"');
		expect(status).toBeGreaterThan(-1);
		expect(markup.slice(0, status)).not.toContain('aria-busy="true"');
		expect(markup.slice(status)).toContain(
			'<div class="test-clock-advance" aria-busy="true">',
		);
	});
});

describe("advance failure alert", () => {
	it("shows the cause, the failing event, its record and the clock time it stopped at", () => {
		const markup = render(<AdvanceFailureAlert failure={FAILURE} />);
		expect(markup).toContain("PAYMENT_PROVIDER_UNAVAILABLE");
		expect(markup).toContain("Daraja did not answer the STK push.");
		expect(markup).not.toContain(FAILURE.message);
		expect(markup).toContain("Subscription renewal");
		expect(markup).toContain(`href="/subscriptions/${SUBSCRIPTION_ID}"`);
		expect(markup).toContain('dateTime="2026-02-01T00:00:00.000Z"');
	});
});

describe("clock timeline", () => {
	const events = (count: number): EventSummary[] =>
		Array.from({ length: count }, (_unused, index) => ({
			id: `evt_0199a0a0-0000-7000-8000-${String(index).padStart(12, "0")}`,
			type: "invoice.paid",
			objectType: "invoice",
			objectId: null,
			deliveryCount: 0,
			lastDeliveryStatus: null,
			successfulDeliveries: 0,
			failedDeliveries: 0,
			createdAt: "2026-09-02T00:00:00.000Z",
		}));
	const timeline = (count: number): string =>
		render(
			<TimelineCard
				events={events(count)}
				record="test clock"
				limit={TEST_CLOCK_TIMELINE_LIMIT}
			/>,
		);

	it("says the list is the newest events only once the clock's own cap is reached", () => {
		expect(timeline(12)).not.toContain("Showing newest");
		expect(timeline(TEST_CLOCK_TIMELINE_LIMIT)).toContain(
			`Showing newest ${TEST_CLOCK_TIMELINE_LIMIT}`,
		);
	});
});
