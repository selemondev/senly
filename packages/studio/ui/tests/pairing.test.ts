import { describe, expect, it, vi } from "vitest";

import { createConnectorClient } from "../src/lib/connector";
import {
	capturePairing,
	capturePairingFromBrowser,
	clearPairing,
	parsePairingLink,
} from "../src/lib/pairing";

const TOKEN_A = "a".repeat(43);
const TOKEN_B = "b".repeat(43);

const fakeStorage = (): Storage => {
	const entries = new Map<string, string>();
	return {
		get length() {
			return entries.size;
		},
		clear: () => entries.clear(),
		getItem: (key) => entries.get(key) ?? null,
		key: (index) => Array.from(entries.keys())[index] ?? null,
		removeItem: (key) => {
			entries.delete(key);
		},
		setItem: (key, value) => {
			entries.set(key, value);
		},
	};
};

const capture = (hash: string, storage: Storage) => {
	let stripped = false;
	const pairing = capturePairing({
		location: { hash, pathname: "/", search: "" },
		storage,
		stripHash: () => {
			stripped = true;
		},
	});
	return { pairing, stripped };
};

describe("capturePairing", () => {
	it("captures the hash credentials and strips the fragment", () => {
		const storage = fakeStorage();

		const { pairing, stripped } = capture(
			`#token=${TOKEN_A}&port=4983`,
			storage,
		);

		expect(pairing).toEqual({ token: TOKEN_A, port: 4983 });
		expect(stripped).toBe(true);
	});

	it("prefers a fresh hash over the stored session", () => {
		const storage = fakeStorage();
		capture(`#token=${TOKEN_A}&port=4983`, storage);

		const { pairing } = capture(`#token=${TOKEN_B}&port=4990`, storage);

		expect(pairing).toEqual({ token: TOKEN_B, port: 4990 });
	});

	it("restores the stored session when no hash is present", () => {
		const storage = fakeStorage();
		capture(`#token=${TOKEN_A}&port=4983`, storage);

		const { pairing, stripped } = capture("", storage);

		expect(pairing).toEqual({ token: TOKEN_A, port: 4983 });
		expect(stripped).toBe(false);
	});

	it("rejects credentials outside the connector's shape", () => {
		const storage = fakeStorage();

		expect(capture("#token=short&port=4983", storage).pairing).toBeNull();
		expect(capture(`#token=${TOKEN_A}&port=80`, storage).pairing).toBeNull();
		expect(capture(`#token=${TOKEN_A}`, storage).pairing).toBeNull();
	});

	it("discards a corrupted stored session instead of failing closed", () => {
		const storage = fakeStorage();
		storage.setItem("senly-studio.pairing", JSON.stringify({ token: "nope" }));

		const { pairing } = capture("", storage);

		expect(pairing).toBeNull();
		expect(storage.getItem("senly-studio.pairing")).toBeNull();
	});

	it("discards a stored session that is not JSON", () => {
		const storage = fakeStorage();
		storage.setItem("senly-studio.pairing", "{not json");

		const { pairing } = capture("", storage);

		expect(pairing).toBeNull();
		expect(storage.getItem("senly-studio.pairing")).toBeNull();
	});

	it("clears the stored session on unpair", () => {
		const storage = fakeStorage();
		capture(`#token=${TOKEN_A}&port=4983`, storage);

		clearPairing(storage);

		expect(capture("", storage).pairing).toBeNull();
	});
});

describe("parsePairingLink", () => {
	it.each([
		[`https://studio.senly.dev/#token=${TOKEN_A}&port=4984`],
		[`  http://127.0.0.1:4983/customers#token=${TOKEN_A}&port=4984\n`],
		[`token=${TOKEN_A}&port=4984`],
	])("reads the token and port from %j", (link) => {
		expect(parsePairingLink(link)).toEqual({ token: TOKEN_A, port: 4984 });
	});

	it.each([
		["https://studio.senly.dev/"],
		["https://studio.senly.dev/#port=4983"],
		[`https://studio.senly.dev/#token=${TOKEN_A}&port=80`],
	])("rejects %j", (link) => {
		expect(parsePairingLink(link)).toBeNull();
	});
});

it("uses same-origin owner access even when a production link carries development credentials", async () => {
	const storage = fakeStorage();
	capture(`#token=${TOKEN_A}&port=4983`, storage);
	let target = "";
	let marker = "";
	let stripped = "";
	vi.stubGlobal("document", {
		head: {
			querySelector: (selector: string) =>
				selector === 'meta[name="senly-studio"][content="production"]'
					? {}
					: null,
		},
	});
	vi.stubGlobal("window", {
		location: {
			origin: "https://studio.shop.test",
			pathname: "/reference/",
			search: "",
			hash: `#token=${TOKEN_B}&port=4992&version=v1`,
		},
		sessionStorage: storage,
		history: {
			replaceState: (_: null, _title: string, url: string) => {
				stripped = url;
			},
		},
	});
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		target = url;
		marker = new Headers(init.headers).get("x-studio-token") ?? "";
		return Response.json({
			connectorVersion: "1",
			protocolVersion: "1.0",
			apiVersion: "v1",
			appName: "shop",
			environment: "production",
			readOnly: false,
		});
	});
	try {
		const pairing = capturePairingFromBrowser();
		if (!pairing) throw new Error("Missing owner session");
		await createConnectorClient(pairing).handshake();
		expect(target).toBe("/api/studio/handshake");
		expect(marker).toBe("cloudflare-access");
		expect(stripped).toBe("/reference/#version=v1");
	} finally {
		vi.unstubAllGlobals();
	}
});
