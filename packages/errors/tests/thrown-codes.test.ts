import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { SENLY_BASE_ERROR_CODES } from "../src/base-error-codes.js";

const packagesDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const roots = [
	join(packagesDir, "senly", "src"),
	join(packagesDir, "errors", "src"),
];

const sourceFiles = (dir: string): string[] =>
	readdirSync(dir).flatMap((entry) => {
		if (entry === "node_modules" || entry === "dist" || entry === "generated")
			return [];
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return path.endsWith(".ts") && !path.endsWith(".d.ts") ? [path] : [];
	});

const skipQuoted = (source: string, start: number): number => {
	const quote = source[start];
	let i = start + 1;
	while (i < source.length && source[i] !== quote) {
		if (source[i] === "\\") i++;
		else if (quote === "`" && source[i] === "$" && source[i + 1] === "{") {
			i = skipBalanced(source, i + 1) - 1;
		}
		i++;
	}
	return i + 1;
};

const skipBalanced = (source: string, open: number): number => {
	let depth = 0;
	let i = open;
	while (i < source.length) {
		const ch = source[i]!;
		if (ch === '"' || ch === "'" || ch === "`") {
			i = skipQuoted(source, i);
			continue;
		}
		if (ch === "(" || ch === "[" || ch === "{") depth++;
		if (ch === ")" || ch === "]" || ch === "}") {
			depth--;
			if (depth === 0) return i + 1;
		}
		i++;
	}
	return i;
};

const secondArgument = (source: string, open: number): string | undefined => {
	let depth = 0;
	let index = 0;
	let start = open + 1;
	let i = open;
	while (i < source.length) {
		const ch = source[i]!;
		if (ch === '"' || ch === "'" || ch === "`") {
			i = skipQuoted(source, i);
			continue;
		}
		if (ch === "(" || ch === "[" || ch === "{") depth++;
		else if (ch === ")" || ch === "]" || ch === "}") {
			depth--;
			if (depth === 0) {
				return index === 1 ? source.slice(start, i).trim() : undefined;
			}
		} else if (ch === "," && depth === 1) {
			if (index === 1) return source.slice(start, i).trim();
			index++;
			start = i + 1;
		}
		i++;
	}
	return undefined;
};

const literalCode = /^["']([A-Za-z0-9_]+)["']$/;
const callSite = /(?:new\s+\w*ApiError|\bsuper)\s*\(/g;

const thrownLiteralCodes = (): Map<string, string> => {
	const found = new Map<string, string>();
	for (const root of roots) {
		for (const file of sourceFiles(root)) {
			const source = readFileSync(file, "utf8");
			for (const match of source.matchAll(callSite)) {
				const open = match.index + match[0].length - 1;
				const arg = secondArgument(source, open);
				const code = arg === undefined ? undefined : literalCode.exec(arg)?.[1];
				if (code && !found.has(code)) found.set(code, file);
			}
		}
	}
	return found;
};

describe("thrown error codes", () => {
	it("finds the codes that source files throw", () => {
		expect(thrownLiteralCodes().size).toBeGreaterThan(100);
	});

	it("lists every thrown literal code in SENLY_BASE_ERROR_CODES", () => {
		const missing = [...thrownLiteralCodes()]
			.filter(([code]) => !(code in SENLY_BASE_ERROR_CODES))
			.map(([code, file]) => `${code} (${file.slice(packagesDir.length + 1)})`);
		expect(missing).toEqual([]);
	});

	it("gives every listed code its own name and a message", () => {
		for (const [key, value] of Object.entries(SENLY_BASE_ERROR_CODES)) {
			expect(value.code).toBe(key);
			expect(value.message.length).toBeGreaterThan(0);
		}
	});
});
