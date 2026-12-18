import pkg from "../../package.json" with { type: "json" };
import { readAppCoreVersion } from "../core/app-version";
import { confirmDestructive } from "../core/confirm";
import { CliError, nextStep } from "../core/errors";
import { detectPackageManager } from "../core/project";
import { cli, quote } from "../core/runner";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import {
	collectUpgradeNotices,
	findSourceFiles,
	planUpgrade,
	writeChanges,
} from "../upgrade/plan";
import {
	type CodemodNotice,
	guideUrl,
	RELEASES,
	type Release,
	releasesBetween,
} from "../upgrade/releases";
import { compareVersions, parseVersion } from "../upgrade/version";

const plural = (count: number, noun: string): string =>
	`${count} ${noun}${count === 1 ? "" : "s"}`;

export const createUpgradeCommand = (releases: readonly Release[]) =>
	defineCommand({
		name: "upgrade",
		summary: "Rewrite app code for the changes between two Senly versions",
		group: "Set up",
		options: {
			from: {
				type: "string",
				hint: "<VERSION>",
				summary: "Set the version the app code is written for",
			},
			to: {
				type: "string",
				hint: "<VERSION>",
				summary: `Set the version to upgrade to (default ${pkg.version})`,
			},
			"dry-run": {
				type: "boolean",
				summary: "Show the rewrites without making them",
			},
			yes: {
				type: "boolean",
				short: "y",
				summary: "Rewrite the files without asking",
			},
		},
		examples: [
			"npx @senly/cli upgrade",
			"npx @senly/cli upgrade --dry-run",
			"npx @senly/cli upgrade --from 1.2.0 --yes",
		],
		notes: [
			"Run it before installing the new version: it reads the installed @senly/core as the version the code is written for, and the CLI's own version as the version to reach.",
			"Each breaking change has a migration guide. The codemods rewrite only the changes a program can make safely; the guide lists the rest.",
			"Rewriting files asks first on a terminal; any other mode needs --yes.",
		],
		context: ["project"],
		result: t.object({
			upgrade: t.object({
				from: t.string("Version the code is written for"),
				to: t.string("Version upgraded to"),
				dryRun: t.boolean(),
				releases: t.array(
					t.object({
						version: t.string("Release with breaking changes"),
						guide: t.string("Migration guide URL"),
						codemods: t.array(
							t.string("Codemod ID"),
							"Codemods in the release",
						),
					}),
					"Releases between the two versions",
				),
				files: t.array(
					t.object({
						path: t.string("File path"),
						codemods: t.array(
							t.string("Codemod ID"),
							"Codemods that changed it",
						),
					}),
					"Files rewritten or to rewrite",
				),
				notices: t.array(
					t.object({
						codemod: t.string("Codemod ID"),
						level: t.enum(["info", "warn"]),
						file: t.string("File path"),
						line: t.optional(t.number("1-based line number")),
						message: t.string("Follow-up instruction or warning"),
					}),
					"Follow-up instructions and warnings reported by codemods",
				),
			}),
			outcome: t.enum(["upgraded", "unchanged", "planned"]),
		}),
		run: async ({ options, cwd, output, prompts }) => {
			const dryRun = options["dry-run"];
			const installed = options.from ?? (await readAppCoreVersion(cwd));
			if (installed === undefined) {
				throw new CliError({
					reason: "core_not_found",
					message: "Couldn't find @senly/core in node_modules.",
					why: "The installed version decides which codemods run.",
					fix: {
						text: "Name the version the code is written for:",
						command: cli("upgrade", "--from", "<version>"),
					},
					data: { option: "--from" },
				});
			}
			const target = options.to ?? pkg.version;
			const lower = parseVersion(installed);
			const upper = parseVersion(target);
			if (lower === null || upper === null) {
				const bad: [string, string][] = [];
				if (lower === null)
					bad.push(["--from", `${installed} isn't a version`]);
				if (upper === null) bad.push(["--to", `${target} isn't a version`]);
				throw new CliError({
					reason: "invalid_version",
					message: `Can't upgrade. ${plural(bad.length, "version")} ${bad.length === 1 ? "is" : "are"} invalid.`,
					rows: bad,
					fix: {
						text: "Write versions as major.minor.patch, such as:",
						command: cli("upgrade", "--from", "1.2.0", "--to", "2.0.0"),
					},
					data: { options: bad.map(([name]) => name) },
				});
			}

			output.rows([
				["From", installed],
				["To", target],
			]);
			const pending =
				compareVersions(lower, upper) < 0
					? releasesBetween(releases, installed, target)
					: [];
			const document = (
				files: { path: string; codemods: string[] }[],
				notices: CodemodNotice[] = [],
			) => ({
				from: installed,
				to: target,
				dryRun,
				releases: pending.map((release) => ({
					version: release.version,
					guide: guideUrl(release.version),
					codemods: release.codemods.map((codemod) => codemod.id),
				})),
				files,
				notices,
			});
			const emitNotices = (notices: readonly CodemodNotice[]): void => {
				if (output.json) return;
				for (const notice of notices) {
					const location =
						notice.line === undefined
							? notice.file
							: `${notice.file}:${notice.line}`;
					output.warn(`${location}: ${notice.message}`);
				}
			};
			const manager = (await detectPackageManager(cwd)) ?? "npm";
			const install = nextStep(
				"Install the new version",
				`${manager} ${manager === "npm" ? "install" : "add"} @senly/core@${target}`,
			);

			if (pending.length === 0) {
				output.success("No breaking changes between these versions");
				return { json: { upgrade: document([]), outcome: "unchanged" } };
			}

			for (const release of pending) {
				output.rows([[`Guide ${release.version}`, guideUrl(release.version)]]);
			}
			const sourceFiles = await findSourceFiles(cwd);
			const changes = await planUpgrade(cwd, sourceFiles, pending);
			const files = changes.map(({ file, codemods }) => ({
				path: file,
				codemods,
			}));
			const changedPaths = new Set(changes.map((change) => change.path));
			const unchangedFiles = sourceFiles.filter(
				(file) => !changedPaths.has(file),
			);
			const notices = [
				...changes.flatMap((change) => change.notices ?? []),
				...(await collectUpgradeNotices(cwd, unchangedFiles, pending)),
			];
			if (output.mode.interactive) {
				output.rows([
					["Scanned", plural(sourceFiles.length, "file")],
					["Rewrites", plural(changes.length, "file")],
					["Review", plural(notices.length, "notice")],
				]);
				const used = new Set(files.flatMap((file) => file.codemods));
				for (const release of pending)
					for (const codemod of release.codemods)
						if (used.delete(codemod.id)) output.info(codemod.summary);
			}
			if (changes.length === 0) {
				emitNotices(notices);
				output.success("No file needs a rewrite");
				return {
					json: { upgrade: document([], notices), outcome: "unchanged" },
					next: [install],
				};
			}

			for (const change of changes) {
				output.diff(
					change.file,
					change.diffBefore ?? change.before,
					change.diffAfter ?? change.after,
				);
			}
			emitNotices(notices);
			const rerun = cli(
				"upgrade",
				...(output.mode.interactive && options.cwd
					? ["--cwd", quote(cwd)]
					: []),
				...(options.from === undefined ? [] : ["--from", options.from]),
				...(options.to === undefined ? [] : ["--to", options.to]),
				...(output.mode.interactive ? [] : ["--yes"]),
			);
			if (dryRun) {
				output.progress("Dry run. Nothing was changed.");
				return {
					json: { upgrade: document(files, notices), outcome: "planned" },
					next: [nextStep("Rewrite the files", rerun)],
				};
			}
			await confirmDestructive(
				{ output, prompts, yes: options.yes },
				{
					action: `rewrite ${plural(changes.length, "file")}`,
					question: `Rewrite ${plural(changes.length, "file")}?`,
					rerun,
					effects: files,
				},
			);
			await writeChanges(changes);
			output.receipt("Rewrote", plural(changes.length, "file"));
			return {
				json: { upgrade: document(files, notices), outcome: "upgraded" },
				next: [install],
			};
		},
	});

export default createUpgradeCommand(RELEASES);
