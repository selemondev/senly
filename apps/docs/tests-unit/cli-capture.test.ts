import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import {
	AGENT_LABELS,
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

/** A run that finished: no error row, and clack's outro (└) is the last row. */
const expectOutro = (run: Transcript): void => {
	const last = run.entries.at(-1);
	expect(last !== undefined && "mark" in last ? last.mark[1] : undefined).toBe(
		"└",
	);
	expect(
		run.entries.some((entry) => "mark" in entry && entry.mark[1] === "■"),
	).toBe(false);
};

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
		const message = (code: string): string => {
			const found = new RegExp(`code: "${code}",\\s*message: "([^"]+)"`).exec(
				migration,
			)?.[1];
			expect(found).toBeTruthy();
			return found ?? "";
		};
		const outros = [
			...source("commands/migrate.ts").matchAll(/output\.outro\("([^"]+)"\)/g),
		].map((match) => match[1]);
		const [preview, loss, clash, apply] = captures.migrate;
		if (!preview || !loss || !clash || !apply)
			throw new Error("expected four migrate runs");
		for (const run of [preview, apply]) {
			expectOutro(run);
			expect(outros).toContain(rows(run).at(-1));
		}
		expect(rows(preview).at(-1)).not.toBe(rows(apply).at(-1));
		expect(rows(loss)).toContain(message("DATA_LOSS_REFUSED"));
		expect(rows(clash)).toContain(message("MIGRATION_BLOCKED"));
		expect(
			rows(clash).some((row) => row.includes("already names an index")),
		).toBe(true);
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

	it("lists a written rule file for every agent the agents --json run names", async () => {
		const document: { data: { agents: AgentId[]; written: string[] } } =
			JSON.parse(captures.json[0]?.stdout ?? "");
		const { agents, written } = document.data;
		expect(agents).toEqual(["claude", "codex", "cursor"]);
		const planned = await planAgentFiles(
			new URL("./no-such-app", import.meta.url).pathname,
			agents,
			"npm",
		);
		expect(written).toEqual(planned.map((change) => change.path));
	});

	it("runs init, generate, agents, trigger and listen for real, each ending on its outro", () => {
		for (const run of [
			captures.init,
			captures.generate,
			captures.agents,
			captures.trigger,
			captures.listen,
		])
			expectOutro(run);
		expect(rows(captures.init).at(-1)).toMatch(/\bmigrate$/);
		expect(captures.initFiles.map((file) => file.name)).toEqual([
			"src/billing.ts",
			".env",
			"CLAUDE.md",
		]);
		expect(captures.initFiles[1]?.code).toMatch(/^DATABASE_URL=$/m);
		expect(rows(captures.generate).at(-1)).toMatch(
			/ senly\/migrations\/\d{14}_create_benefit_files\.sql$/,
		);
		for (const label of [AGENT_LABELS.claude, AGENT_LABELS.codex])
			expect(rows(captures.agents).at(-1)).toContain(label);
		expect(
			rows(captures.trigger).some((row) => row.endsWith("+254712345678")),
		).toBe(true);
		expect(
			rows(captures.trigger).some((row) => /\bpi_[0-9a-f-]{36}\b/.test(row)),
		).toBe(true);
		expect(
			rows(captures.listen).some((row) => row.includes("payment.succeeded")),
		).toBe(true);
	});

	it("composes ai from the CLI's own labels", () => {
		expect(rows(captures.ai)).toContain(`${AGENT_LABELS.claude} is working`);
		expect(rows(captures.ai).at(-1)).toBe(
			`${AGENT_LABELS.claude} finished and the checks pass`,
		);
	});
});
