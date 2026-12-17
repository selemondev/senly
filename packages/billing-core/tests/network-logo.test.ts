import { describe, expect, it } from "vitest";

import { MPESA_LOGO, scopeNetworkLogo } from "../src/networks";
import { stablecoinNetworkLogo } from "../src/stablecoin-networks";

describe("scopeNetworkLogo", () => {
	it("prefixes each gradient id and every fill that points at it", () => {
		const solana = stablecoinNetworkLogo("solana");
		if (!solana) throw new Error("no Solana mark");
		const scoped = scopeNetworkLogo(solana, ":r3:");
		const ids = scoped.gradients?.map((gradient) => gradient.id) ?? [];
		expect(ids).toEqual(["r3-solana-mark"]);
		for (const path of scoped.paths)
			expect(path.fill).toBe("url(#r3-solana-mark)");
	});

	it("gives two copies different ids", () => {
		const solana = stablecoinNetworkLogo("solana");
		if (!solana) throw new Error("no Solana mark");
		const first = scopeNetworkLogo(solana, "a");
		const second = scopeNetworkLogo(solana, "b");
		expect(first.gradients?.[0]?.id).not.toBe(second.gradients?.[0]?.id);
	});

	it("returns a logo without gradients unchanged", () => {
		expect(scopeNetworkLogo(MPESA_LOGO, "a")).toBe(MPESA_LOGO);
	});
});
