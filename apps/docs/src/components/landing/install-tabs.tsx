import type { ReactNode } from "react";

import {
	InstallTabsView,
	type InstallCommand,
	type InstallSurface,
} from "./install-tabs-view";
import { highlightCommand } from "./kit/highlight";
import {
	installCommand,
	runCommand,
	type PackageManager,
} from "./kit/install-command";

/** `install` adds the core package; `run` starts the CLI without installing it. */
type InstallKind = "install" | "run";

const COMMAND: Record<InstallKind, (manager: PackageManager) => string> = {
	install: (manager) => installCommand(manager, "@senly/core"),
	run: (manager) => runCommand(manager, "@senly/cli", "init"),
};

/** The command for each package manager, highlighted on the server so it paints in colour. */
export async function InstallTabs({
	className,
	kind = "install",
	surface = "card",
	cursor,
}: {
	className?: string;
	kind?: InstallKind;
	surface?: InstallSurface;
	/** Drawn right after the command, like a terminal's cursor. */
	cursor?: ReactNode;
}) {
	const highlight = async (
		manager: PackageManager,
	): Promise<InstallCommand> => {
		const text = COMMAND[kind](manager);
		return { text, tokens: await highlightCommand(text) };
	};
	const [npm, pnpm, yarn, bun] = await Promise.all([
		highlight("npm"),
		highlight("pnpm"),
		highlight("yarn"),
		highlight("bun"),
	]);
	// `satisfies` fails the type check when a package manager is added but not highlighted here.
	const commands = { npm, pnpm, yarn, bun } satisfies Record<
		PackageManager,
		InstallCommand
	>;
	return (
		<InstallTabsView
			className={className}
			commands={commands}
			surface={surface}
			cursor={cursor}
		/>
	);
}
