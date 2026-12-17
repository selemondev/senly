// The random search only produces compiling schemas, so this file is what covers the rejection branches.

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
		const detail =
			thrown instanceof Error
				? `${thrown.name}: ${thrown.message.split("\n")[0]}`
				: String(thrown);
		expect(
			thrown,
			`rejections must arrive as SchemaError, got ${detail}`,
		).toBeInstanceOf(SchemaError);
		if (!(thrown instanceof SchemaError)) {
			throw new Error(`expected SchemaError, got ${detail}`);
		}

		const codes = thrown.issues.map((issue) => issue.code);
		expect(
			codes,
			`expected issue code "${entry.code}", got [${codes.join(", ")}]`,
		).toContain(entry.code);
	});

	it("covers a broad set of distinct issue codes", () => {
		// Some codes are unreachable, and an exact count would only test the constant, so this is a floor.
		const codes = new Set(MALFORMED_CASES.map((entry) => entry.code));
		expect(codes.size).toBeGreaterThanOrEqual(30);
	});

	it("has a rejection case for EVERY issue code the engine can emit", () => {
		// Scanning code literals forces a case or exemption for each new code; the floor catches suite shrinkage.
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
				const code = match[1];
				if (code !== undefined) emitted.add(code);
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
		// `orphaned_plugin_artifacts` comes from markPluginArtifactsOrphaned, which a host calls when removing a plugin.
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
