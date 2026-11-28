// @vitest-environment happy-dom
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { InflowReconciliation } from "../../src/lanes/domain/contract";
import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient } from "../src/lib/domain-client";
import {
	filterInflowRows,
	InflowReconciliationContent,
	summarizeInflowReconciliation,
} from "../src/routes/reconciliation/index";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("no handshake expected")),
};

const REPORT: InflowReconciliation = {
	from: "2026-10-28T00:00:00.000Z",
	to: "2026-11-27T00:00:00.000Z",
	days: 30,
	rows: [
		{
			provider: "EVM",
			network: "base",
			networkName: "Base",
			assetId: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
			currency: "USD",
			day: "2026-11-26",
			receipts: {
				settled: { count: 2, baseUnits: "2000000" },
				ignored: { count: 1, baseUnits: "1000" },
				dropped: { count: 1, baseUnits: "100000" },
				suspense: {
					count: 1,
					baseUnits: "500000",
					oldestOccurredAt: "2026-11-26T08:15:00.000Z",
				},
			},
			settled: 200,
			clearingDebits: 200,
			difference: 0,
			receiptIds: ["rcpt-1", "rcpt-2"],
			entryIds: ["le-1", "le-2"],
		},
		{
			provider: "EVM",
			network: "base",
			networkName: "Base",
			assetId: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
			currency: "USD",
			day: "2026-11-25",
			receipts: {
				settled: { count: 0, baseUnits: "0" },
				ignored: { count: 0, baseUnits: "0" },
				dropped: { count: 0, baseUnits: "0" },
				suspense: { count: 0, baseUnits: "0", oldestOccurredAt: null },
			},
			settled: 0,
			clearingDebits: 500,
			difference: -500,
			receiptIds: [],
			entryIds: ["le-orphan-42"],
		},
	],
};

let root: Root | null = null;

const mount = async (element: ReactElement): Promise<HTMLElement> => {
	const router = createRouter({
		routeTree: createRootRoute(),
		history: createMemoryHistory(),
	});
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(
			<RouterContextProvider router={router}>{element}</RouterContextProvider>,
		);
	});
	return host;
};

afterEach(async () => {
	vi.unstubAllGlobals();
	if (root !== null) {
		const active = root;
		root = null;
		await act(async () => {
			active.unmount();
		});
	}
	document.body.innerHTML = "";
});

describe("reconciliation view", () => {
	it("summarizes differences and suspense counts and filters rows", () => {
		expect(summarizeInflowReconciliation(REPORT.rows)).toEqual({
			rowCount: 2,
			differenceRowCount: 1,
			suspenseReceiptCount: 1,
			oldestSuspenseAt: "2026-11-26T08:15:00.000Z",
		});
		expect(filterInflowRows(REPORT.rows, "all")).toHaveLength(2);
		expect(filterInflowRows(REPORT.rows, "differences")).toEqual([
			REPORT.rows[1],
		]);
		expect(filterInflowRows(REPORT.rows, "suspense")).toEqual([REPORT.rows[0]]);
	});

	it("renders the 30-day closed window and surfaces orphan entry IDs on non-zero differences", async () => {
		const host = await mount(
			<InflowReconciliationContent report={REPORT} filter="all" />,
		);

		expect(host.textContent).toContain("Last 30 closed UTC days");
		expect(host.textContent).toContain("2026-10-28 to 2026-11-26");
		expect(host.textContent).toContain("1 difference");
		expect(host.textContent).toContain("le-orphan-42");
		expect(host.textContent).toContain(
			"2 settled · 1 suspense · 1 ignored · 1 dropped",
		);
	});

	it("fetches inflow reconciliation through the domain client", async () => {
		const calls: string[] = [];
		vi.stubGlobal("fetch", (url: string) => {
			calls.push(url);
			return Promise.resolve(
				new Response(JSON.stringify(REPORT), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
			);
		});

		const client = createDomainClient(CONNECTOR, PAIRING);
		const result = await client.getInflowReconciliation({ days: 30 });
		expect(result).toEqual(REPORT);
		expect(calls).toEqual([
			"http://127.0.0.1:4983/api/studio/domain/reconciliation/inflows?days=30",
		]);
	});
});
