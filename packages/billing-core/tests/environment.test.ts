import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { HANDHELD_MEDIA_QUERY, readEnvironment } from "../src/environment";

describe("readEnvironment", () => {
	it("is handheld when the page has no hover and a coarse pointer", () => {
		const matchMedia = vi.fn((query: string) => ({
			matches: query === "(hover: none) and (pointer: coarse)",
		}));
		expect(readEnvironment(matchMedia)).toEqual({ handheld: true });
		expect(matchMedia).toHaveBeenCalledWith(HANDHELD_MEDIA_QUERY);
		expect(matchMedia).toHaveBeenCalledTimes(1);
	});

	it("is not handheld when the query does not match", () => {
		expect(readEnvironment(() => ({ matches: false }))).toEqual({
			handheld: false,
		});
	});

	it("is not handheld without matchMedia", () => {
		expect(readEnvironment()).toEqual({ handheld: false });
	});

	it("never reads the user agent anywhere in billing-core", () => {
		const root = fileURLToPath(new URL("../src", import.meta.url));
		const files: string[] = [];
		const walk = (directory: string) => {
			for (const entry of readdirSync(directory)) {
				const path = join(directory, entry);
				if (statSync(path).isDirectory()) walk(path);
				else if (/\.(ts|js)$/.test(entry)) files.push(path);
			}
		};
		walk(root);
		const offenders = files.filter((file) =>
			/userAgent/.test(readFileSync(file, "utf8")),
		);
		expect(offenders).toEqual([]);
	});
});
