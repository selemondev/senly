import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import { AGENT_LABELS } from "../../../packages/cli/src/commands/agents/targets";
import {
	captureCli,
	EXIT,
	type CliCaptures,
} from "../src/components/cli/media/capture";
import type { Transcript } from "../src/components/landing/cli-transcripts";

const source = (path: string): string =>
	readFileSync(
		new URL(`../../../packages/cli/src/${path}`, import.meta.url),
		"utf8",
	);

/** Every row the transcript shows, note bodies included, without gutter marks. */
const rows = (run: Transcript): string[] =>
	run.entries.flatMap((entry) => {
		if ("note" in entry) {
			if (entry.part === "top") return [entry.note.title];
			if (entry.part === "pad" || entry.part === "bottom") return [];
			return [entry.note.body[entry.part] ?? ""];
		}
		if ("kind" in entry) return [entry.message];
		return [entry.text.trim()];
	});

let captures: CliCaptures;

beforeAll(async () => {
	captures = await captureCli();
}, 60_000);

describe("captureCli", () => {
	it("shows every doctor check under its label from doctor.ts, with pass, warn and fail", () => {
		const titles = /const TITLES = \{([^}]*)\}/.exec(
			source("commands/doctor.ts"),
		);
		const labels = [...(titles?.[1] ?? "").matchAll(/: "([^"]+)"/g)].map(
			(match) => match[1] ?? "",
		);
		expect(labels).toHaveLength(9);
		const shown = rows(captures.doctor);
		for (const label of labels)
			expect(shown.some((row) => row.startsWith(`${label}: `))).toBe(true);
		const marks = new Set(
			captures.doctor.entries.flatMap((entry) =>
				"mark" in entry ? [entry.mark[1]] : [],
			),
		);
		expect([...marks]).toEqual(expect.arrayContaining(["◆", "▲", "■"]));
	});

	it("shows migrate's refusals with the messages from migration.ts", () => {
		const migration = source("commands/migration.ts");
		const message = (code: string): string =>
			new RegExp(`code: "${code}",\\s*message: "([^"]+)"`).exec(
				migration,
			)?.[1] ?? "";
		const [preview, loss, clash, apply] = captures.migrate.map(rows);
		expect(preview).toContain("Dry run: nothing was changed.");
		expect(loss).toContain(message("DATA_LOSS_REFUSED"));
		expect(clash).toContain(message("MIGRATION_BLOCKED"));
		expect(clash?.some((row) => row.includes("already names an index"))).toBe(
			true,
		);
		expect(apply).toContain("Database updated");
	});

	it("prints one JSON document per run, ok only when the exit code is 0, with exit codes from errors.ts", () => {
		const documents = captures.json.map((run) => {
			const document: { ok: boolean; error?: { code: string } } = JSON.parse(
				run.stdout,
			);
			return { ...run, document };
		});
		for (const run of documents)
			expect(run.document.ok).toBe(run.exitCode === 0);
		expect(
			documents.map((run) => [run.exitCode, run.document.error?.code]),
		).toEqual([
			[EXIT.ok, undefined],
			[EXIT.refused, "CONFIRM_REQUIRED"],
			[EXIT.refused, "DATA_LOSS_REFUSED"],
			[EXIT.failure, "APP_UNREACHABLE"],
		]);
	});

	it("runs init, generate, agents, trigger and listen for real", () => {
		expect(rows(captures.init).at(-1)).toBe(
			"Billing is mounted at /api/billing. Next: npx @senly/cli migrate",
		);
		expect(captures.initFiles.map((file) => file.name)).toEqual([
			"src/billing.ts",
			".env",
			"CLAUDE.md",
		]);
		expect(captures.initFiles[1]?.code).toMatch(/^DATABASE_URL=$/m);
		expect(rows(captures.generate).at(-1)).toMatch(
			/^Migration written to senly\/migrations\/\d{14}_create_benefit_files\.sql$/,
		);
		expect(rows(captures.agents).at(-1)).toBe(
			"Claude Code, Codex now follow the Senly rules.",
		);
		expect(rows(captures.trigger)).toContain(
			"Sent the payment prompt to +254712345678",
		);
		expect(
			rows(captures.trigger).some((row) =>
				/^Created payment pi_[0-9a-f-]{36} \(KES 1\.00\)$/.test(row),
			),
		).toBe(true);
		expect(rows(captures.listen).at(-1)).toBe("Stopped listening.");
	});

	it("composes ai from the CLI's own labels", () => {
		expect(rows(captures.ai)).toContain(`${AGENT_LABELS.claude} is working`);
		expect(rows(captures.ai).at(-1)).toBe(
			`${AGENT_LABELS.claude} finished and the checks pass`,
		);
	});
});
