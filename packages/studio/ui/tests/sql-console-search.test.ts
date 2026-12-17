import { describe, expect, it } from "vitest";

import type { DraftStore } from "../src/routes/database/console/draft";
import {
	consoleScopeKey,
	readDraft,
	seedScoped,
	writeDraft,
} from "../src/routes/database/console/draft";
import {
	consoleSearchSchema,
	SHARE_SQL_MAX_CHARS,
	shareableSearch,
} from "../src/routes/database/console/search";
import { activeNavTo } from "../src/shell/nav";

const handshake = (appName: string) => ({
	connectorVersion: "0.0.0",
	protocolVersion: "1.0" as const,
	apiVersion: "2026-09-01",
	appName,
	environment: "development" as const,
	readOnly: false,
});

const memoryStore = (): DraftStore & { entries: Map<string, string> } => {
	const entries = new Map<string, string>();
	return {
		entries,
		getItem: (key) => entries.get(key) ?? null,
		setItem: (key, value) => {
			entries.set(key, value);
		},
		removeItem: (key) => {
			entries.delete(key);
		},
	};
};

const denyingStore = (): DraftStore => {
	const deny = (): never => {
		throw new DOMException("denied", "SecurityError");
	};
	return { getItem: deny, setItem: deny, removeItem: deny };
};

const fullStore = (): DraftStore & { entries: Map<string, string> } => {
	const store = memoryStore();
	return {
		...store,
		setItem: () => {
			throw new DOMException("quota", "QuotaExceededError");
		},
		removeItem: () => {
			throw new DOMException("quota", "QuotaExceededError");
		},
	};
};

describe("consoleSearchSchema", () => {
	it("seeds the editor from a shared link", () => {
		expect(consoleSearchSchema.parse({ sql: "select 1" })).toEqual({
			sql: "select 1",
		});
	});

	it("heals a hand-edited link instead of throwing into an error boundary", () => {
		expect(
			consoleSearchSchema.parse({ sql: "x".repeat(SHARE_SQL_MAX_CHARS + 1) }),
		).toEqual({ sql: undefined });
		expect(consoleSearchSchema.parse({ sql: 42 })).toEqual({ sql: undefined });
	});
});

describe("shareableSearch", () => {
	it("carries the query when a link can hold it", () => {
		expect(shareableSearch("select * from customers")).toEqual({
			sql: "select * from customers",
		});
	});

	it("carries nothing when the query is too long for a URL, or empty", () => {
		expect(shareableSearch("x".repeat(SHARE_SQL_MAX_CHARS + 1))).toEqual({
			sql: undefined,
		});
		expect(shareableSearch("   ")).toEqual({ sql: undefined });
	});
});

describe("the console draft", () => {
	it("survives between reloads", () => {
		const store = memoryStore();
		writeDraft(store, "development:shop", "select 1");
		expect(readDraft(store, "development:shop")).toBe("select 1");
	});

	it("clears its slot rather than storing an empty draft", () => {
		const store = memoryStore();
		writeDraft(store, "development:shop", "select 1");
		writeDraft(store, "development:shop", "");
		expect(store.entries.size).toBe(0);
		expect(readDraft(store, "development:shop")).toBe("");
	});

	it("keeps two apps in one browser out of each other's draft", () => {
		const store = memoryStore();
		const shop = consoleScopeKey(handshake("shop"));
		const billing = consoleScopeKey(handshake("billing"));
		writeDraft(store, shop, "select * from orders");
		writeDraft(store, billing, "select * from invoices");
		expect(readDraft(store, shop)).toBe("select * from orders");
		expect(readDraft(store, billing)).toBe("select * from invoices");
	});

	it("re-seeds from the new app's slot when a re-pair swaps the scope", () => {
		const store = memoryStore();
		const shop = consoleScopeKey(handshake("shop"));
		const billing = consoleScopeKey(handshake("billing"));
		writeDraft(store, shop, "select * from orders");
		writeDraft(store, billing, "select * from invoices");

		const held = { scope: shop, value: readDraft(store, shop) };
		const reseeded = seedScoped(held, billing, (key) => readDraft(store, key));

		expect(reseeded.value).toBe("select * from invoices");
		writeDraft(store, reseeded.scope, reseeded.value);
		expect(readDraft(store, shop)).toBe("select * from orders");
	});

	it("leaves a draft alone while the scope stands still", () => {
		const store = memoryStore();
		const shop = consoleScopeKey(handshake("shop"));
		writeDraft(store, shop, "select * from orders");

		const typing = { scope: shop, value: "select * from orders where id" };
		expect(seedScoped(typing, shop, (key) => readDraft(store, key))).toBe(
			typing,
		);
	});

	it("keeps typing working in an origin that refuses storage", () => {
		const store = denyingStore();
		const shop = consoleScopeKey(handshake("shop"));

		expect(writeDraft(store, shop, "select * from orders")).toBe(false);
		expect(writeDraft(store, shop, "")).toBe(false);
		expect(readDraft(store, shop)).toBe("");
	});

	it("leaves the stored draft standing when a write is refused", () => {
		const store = fullStore();
		const shop = consoleScopeKey(handshake("shop"));
		store.entries.set(`senly-studio.console.draft.${shop}`, "select 1");

		expect(writeDraft(store, shop, "select 1 -- refused")).toBe(false);

		expect(readDraft(store, shop)).toBe("select 1");
	});
});

describe("activeNavTo", () => {
	it("lights the console alone, not the table explorer with it", () => {
		expect(activeNavTo("/database/console")).toBe("/database/console");
	});

	it("keeps the explorer lit while a table is open", () => {
		expect(activeNavTo("/database/customers")).toBe("/database");
	});

	it("matches a destination exactly when nothing deeper applies", () => {
		expect(activeNavTo("/database")).toBe("/database");
	});

	it("lights nothing on a path no item owns", () => {
		expect(activeNavTo("/settings/tokens")).toBeUndefined();
	});
});
