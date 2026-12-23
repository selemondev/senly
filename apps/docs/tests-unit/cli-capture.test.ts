import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import {
	type AgentId,
	planAgentFiles,
} from "../../../packages/cli/src/commands/agents/targets";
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

const expectFinished = (run: Transcript): void => {
	const shown = rows(run);
	expect(shown.at(-1)).toBeTruthy();
	expect(shown.some((row) => row.startsWith("✗ "))).toBe(false);
};

let captures: CliCaptures;

beforeAll(async () => {
	captures = await captureCli();
}, 120_000);

describe("captureCli", () => {
	it("shows every doctor check under its label from doctor.ts, with pass, warn and fail", () => {
		const titles = /const TITLES = \{([^}]*)\}/.exec(
			source("commands/doctor.ts"),
		);
		const labels = [...(titles?.[1] ?? "").matchAll(/: "([^"]+)"/g)].map(
			(match) => match[1] ?? "",
		);
		const shown = rows(captures.doctor);
		const total = shown
			.map((row) => / of (\d+) checks failed\.$/.exec(row)?.[1])
			.find((count) => count !== undefined);
		expect(labels).toHaveLength(Number(total));
		for (const label of labels)
			expect(
				shown.some((row) => new RegExp(`^[✓✗!] ${label}  `).test(row)),
			).toBe(true);
		const marks = new Set(shown.map((row) => row.charAt(0)));
		expect([...marks]).toEqual(expect.arrayContaining(["✓", "!", "✗"]));
	});

	it("shows migrate's dry run, refusals and apply with the messages from the CLI source", () => {
		const migrate = source("commands/migrate.ts");
		const blocked = /reason: "migration_blocked",\s*message: "([^"]+)"/.exec(
			source("commands/migration.ts"),
		)?.[1];
		expect(blocked).toBeTruthy();
		const [preview, loss, clash, apply] = captures.migrate;
		if (!preview || !loss || !clash || !apply)
			throw new Error("expected four migrate runs");
		const dryRun = /output\.progress\("(Dry run[^"]+)"\)/.exec(migrate)?.[1];
		expect(dryRun).toBeTruthy();
		expect(rows(preview).at(-1)).toBe(dryRun);
		expect(migrate).toContain('output.receipt("Applied", changes)');
		expect(
			rows(apply).some((row) => /^✓ Applied\s+\d+ changes$/.test(row)),
		).toBe(true);
		expect(
			rows(loss).some((row) => row.includes("drops or rewrites existing data")),
		).toBe(true);
		expect(rows(loss).some((row) => row.startsWith("✗ "))).toBe(true);
		expect(rows(clash)).toContain(`✗ ${blocked}`);
		expect(
			rows(clash).some((row) => row.includes("already names an index")),
		).toBe(true);
	});

	it("prints one JSON document per run, with a status and reason only on failure and exit codes from errors.ts", () => {
		const documents = captures.json.map((run) => {
			const document: { status?: string; reason?: string } = JSON.parse(
				run.stdout,
			);
			return { ...run, document };
		});
		for (const run of documents)
			expect(run.document.status === undefined).toBe(run.exitCode === 0);
		expect(documents.map((run) => [run.exitCode, run.document.reason])).toEqual(
			[
				[EXIT.ok, undefined],
				[EXIT.ok, undefined],
				[EXIT.usage, "confirmation_required"],
				[EXIT.failure, "app_unreachable"],
			],
		);
	});

	it("lists a written rule file for every agent the agents --json run names", async () => {
		const document: { agents: AgentId[]; files: string[] } = JSON.parse(
			captures.json[0]?.stdout ?? "",
		);
		expect(document.agents).toEqual(["claude", "codex", "cursor"]);
		const planned = await planAgentFiles(
			new URL("./no-such-app", import.meta.url).pathname,
			document.agents,
			"npm",
		);
		expect(document.files).toEqual(
			expect.arrayContaining(planned.map((change) => change.path)),
		);
	});

	it("runs init, generate, agents, trigger and listen for real, each ending on its next step", () => {
		for (const run of [
			captures.init,
			captures.generate,
			captures.agents,
			captures.trigger,
		])
			expectFinished(run);
		expect(rows(captures.init).at(-1)).toMatch(/\bmigrate$/);
		expect(captures.initFiles.map((file) => file.name)).toEqual([
			"src/billing.ts",
			".env",
			"CLAUDE.md",
		]);
		expect(captures.initFiles[1]?.code).toMatch(/^DATABASE_URL=$/m);
		expect(
			rows(captures.generate).some((row) =>
				/^✓ Created\s+senly\/migrations\/\d{14}_create_benefit_files\.sql$/.test(
					row,
				),
			),
		).toBe(true);
		expect(rows(captures.generate).at(-1)).toMatch(/\bmigrate$/);
		expect(rows(captures.agents)).toContain("✓ Updated         AGENTS.md");
		expect(rows(captures.agents).at(-1)).toMatch(/\bagents run\b/);
		expect(
			rows(captures.trigger).some((row) =>
				row.includes("recorded payment_intent.succeeded"),
			),
		).toBe(true);
		expect(
			rows(captures.trigger).some((row) => /\bpi_[0-9a-f-]{36}\b/.test(row)),
		).toBe(true);
		expect(
			rows(captures.listen).some((row) => row.includes("Payment succeeded")),
		).toBe(true);
		expect(rows(captures.listen).at(-1)).toContain("Stopped listening");
	});

	it("records the agent edit, diagnostics and type check in CLI order", () => {
		const shown = rows(captures.ai);
		expect(captures.ai.command).toBe(
			'npx @senlys/cli@next ai "add a yearly plan"',
		);
		const expected = [
			"Claude Code is working…",
			"1 file changed, 1 insertion(+)",
			'+export const yearly = "price_pro_year";',
			"Running the checks…",
			"✗ redis Missing REDIS_URL for ioredis",
			"✗ providerReport No provider is active",
			"Running the type check…",
			"✓ Types check",
			"✓ Claude Code finished",
			"! Doctor found problems",
			"✗ Checks fail after Claude Code finished.",
		];
		const lines = shown.map((line) => line.replace(/\s+/g, " "));
		expect(lines.some((line) => line.startsWith("?? "))).toBe(false);
		let previous = -1;
		for (const message of expected) {
			const index = lines.indexOf(message);
			expect(index, message).toBeGreaterThan(previous);
			previous = index;
		}
		expect(shown.at(-1)).toMatch(/\bdoctor$/);
	});
});
