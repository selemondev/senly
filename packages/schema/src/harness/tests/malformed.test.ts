/**
 * Failure paths first.
 *
 * Every rejection the package can produce, asserted by ISSUE CODE. Branch
 * coverage over `validators/schema.ts` and `compiler.ts` is what this file is
 * for: the randomized search only produces schemas that compile, so without it
 * more than half of each file never executes.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { defineTable } from "@/builder/table";
import { buildSchema, markPluginArtifactsOrphaned } from "@/engine/compiler";
import { SchemaError } from "@/engine/errors/schema-error";
import {
	BUILD_SCHEMA_EXEMPT_CODES,
	MALFORMED_CASES,
	UNREACHABLE_VALIDATIONS,
	VALID_PLUGIN_CASES,
} from "@/harness/malformed";

describe("rejections", () => {
	it.each(
		MALFORMED_CASES.map(
			(entry, index) =>
				[`${index}: ${entry.code} — ${entry.description}`, entry] as const,
		),
	)("%s", (_label, entry) => {
		let thrown: unknown;
		try {
			buildSchema(entry.input);
		} catch (error) {
			thrown = error;
		}

		expect(
			thrown,
			`expected "${entry.description}" to be rejected`,
		).toBeDefined();
		expect(
			thrown,
			`rejections must arrive as SchemaError, got ${String((thrown as Error)?.name)}: ${String((thrown as Error)?.message).split("\n")[0]}`,
		).toBeInstanceOf(SchemaError);

		const codes = (thrown as SchemaError).issues.map((issue) => issue.code);
		expect(
			codes,
			`expected issue code "${entry.code}", got [${codes.join(", ")}]`,
		).toContain(entry.code);
	});

	it("covers a broad set of distinct issue codes", () => {
		// Not "every code": several are unreachable through any input the package
		// itself can construct, and asserting a number that has to be edited every
		// time a code is added is a test of the constant, not of the suite.
		const codes = new Set(MALFORMED_CASES.map((entry) => entry.code));
		expect(codes.size).toBeGreaterThanOrEqual(30);
	});

	it("has a rejection case for EVERY issue code the engine can emit", () => {
		// Scan issue-code literals so each new code requires a case or explicit
		// exemption. The numeric floor independently detects suite shrinkage.
		const engineDir = fileURLToPath(new URL("../../engine", import.meta.url));
		const sources: string[] = [];
		const walk = (dir: string): void => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const path = join(dir, entry.name);
				if (entry.isDirectory()) walk(path);
				else if (
					entry.name.endsWith(".ts") &&
					!entry.name.endsWith(".test.ts")
				) {
					sources.push(readFileSync(path, "utf8"));
				}
			}
		};
		walk(engineDir);
		const emitted = new Set<string>();
		for (const source of sources) {
			for (const match of source.matchAll(/\bcode: "([a-z_]+)"/g)) {
				emitted.add(match[1] as string);
			}
		}
		const unreachable = new Set(
			UNREACHABLE_VALIDATIONS.map((entry) => entry.code),
		);
		const exempt = new Set(
			BUILD_SCHEMA_EXEMPT_CODES.map((entry) => entry.code),
		);
		const covered = new Set(MALFORMED_CASES.map((entry) => entry.code));
		const missing = [...emitted].filter(
			(code) =>
				!unreachable.has(code) && !exempt.has(code) && !covered.has(code),
		);
		expect(
			missing,
			`issue codes with no rejection case in malformed.ts: ${missing.join(", ")}`,
		).toEqual([]);
	});

	it("exempt codes are produced by their documented route instead", () => {
		// `orphaned_plugin_artifacts` is a warning from markPluginArtifactsOrphaned,
		// the function a host calls when a plugin is removed.
		const schema = buildSchema({
			tables: { t: defineTable("t", { id: column.id() }) },
		});
		const marked = markPluginArtifactsOrphaned(schema, "removed_plugin");
		expect(
			marked.issues.some((issue) => issue.code === "orphaned_plugin_artifacts"),
		).toBe(true);
	});
});

describe("plugin composition — the paths that must succeed", () => {
	it.each(
		VALID_PLUGIN_CASES.map((entry) => [entry.description, entry] as const),
	)("%s", (_label, entry) => {
		const schema = buildSchema(entry.input);
		expect(schema.issues.filter((issue) => issue.level === "error")).toEqual(
			[],
		);
		entry.expect(schema);
	});
});

describe("validation branches no input can reach", () => {
	// Discovered by trying to write a rejection case for every issue code. These
	// are reported, not fixed: the finding is that a coverage report showing them
	// uncovered is telling the truth, and no test can change that.
	it.each(UNREACHABLE_VALIDATIONS.map((entry) => [entry.code, entry] as const))(
		"%s is unreachable through buildSchema",
		(_code, entry) => {
			let thrown: unknown;
			try {
				buildSchema(entry.nearest.input);
			} catch (error) {
				thrown = error;
			}
			const codes =
				thrown instanceof SchemaError
					? thrown.issues.map((issue) => issue.code)
					: [];
			expect(
				codes,
				`${entry.code} became reachable — delete its UNREACHABLE_VALIDATIONS entry. ${entry.why}`,
			).not.toContain(entry.code);
			if (entry.nearest.producesInstead === null) {
				expect(thrown, `${entry.site}: ${entry.why}`).toBeUndefined();
			} else {
				expect(codes).toContain(entry.nearest.producesInstead);
			}
		},
	);
});
