import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import pkg from "../../package.json" with { type: "json" };
import { CLI_DOCS_URL } from "./links";
import type { Mode } from "./mode";
import { detectPackageManager, isPackageManager } from "./project";
import { invokingRunner } from "./runner";
import { visibleLength } from "./wrap";

const mark = [
	"        ⢀⣤⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠿⠋",
	"     ⣀⣴⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡿⠟⠋",
	"   ⠰⠾⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠛⠉",
	"       ⢀⣤⣶⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠟⠂",
	"    ⣀⣴⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡿⠛⠉",
	"  ⠴⠾⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠿⠟⠋⠁",
	"      ⢀⣤⣶⣶⣶⣶⣶⣶⣶⣶⣶⣶⣶⣶⣶⣶⣶⣶⣶⡶⠖",
	"   ⣀⣤⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠿⠛⠉",
	" ⣴⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡿⠟⠋⠁",
];

export const welcomePanel = (
	mode: Mode,
	api: string,
	manager: string,
): string => {
	const { err, stderr } = mode;
	const runtime = process.versions.bun
		? "Bun " + process.versions.bun
		: "Node " + process.versions.node;
	const rows = [
		err.bold("Senly CLI"),
		"",
		"Version       " + pkg.version,
		"Default API   " + api,
		"Runtime       " + runtime,
		"Manager       " + manager,
		"",
		err.cyan(CLI_DOCS_URL),
	];
	const width = Math.max(...rows.map(visibleLength));
	if (stderr.columns < width + 35) {
		const compact = ["    ◢████████◤", "  ◢████████◤", "◢████████◤"].join("\n");
		const title = stderr.color
			? "\x1b[38;5;202m" + compact + "\x1b[39m"
			: compact;
		return [title, ...rows.filter(Boolean)].join("\n");
	}
	return mark
		.map((row, i) => {
			const logo = stderr.color ? "\x1b[38;5;202m" + row + "\x1b[39m" : row;
			return (
				"  " +
				logo +
				" ".repeat(33 - row.length) +
				(rows[i] ?? "")
			).trimEnd();
		})
		.join("\n");
};

export const firstWelcome = async (
	mode: Mode,
	cwd: string,
	env: NodeJS.ProcessEnv,
	manager?: string,
): Promise<string | undefined> => {
	if (!mode.interactive || !mode.stdout.tty || env.TERM === "dumb") return;
	const state =
		process.platform === "win32" ? env.LOCALAPPDATA : env.XDG_STATE_HOME;
	const dir = join(
		state && isAbsolute(state) ? state : join(homedir(), ".local", "state"),
		"senly",
	);
	try {
		await mkdir(dir, { recursive: true, mode: 0o700 });
		await writeFile(join(dir, "welcome"), "", { flag: "wx", mode: 0o600 });
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST")
			return;
	}
	const [{ DEFAULT_VERSION }, detected] = await Promise.all([
		import("@senly/core"),
		manager && isPackageManager(manager)
			? manager
			: detectPackageManager(cwd).catch(() => null),
	]);
	return welcomePanel(
		mode,
		DEFAULT_VERSION,
		detected ?? invokingRunner(env) ?? "npm",
	);
};
