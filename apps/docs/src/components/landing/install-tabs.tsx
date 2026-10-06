import { InstallTabsView, type InstallCommand } from "./install-tabs-view";
import { highlightCommand } from "./kit/highlight";
import { installCommand, type PackageManager } from "./kit/install-command";

const PACKAGE = "@senly/core";

async function highlightInstall(
	manager: PackageManager,
): Promise<InstallCommand> {
	const text = installCommand(manager, PACKAGE);
	return { text, tokens: await highlightCommand(text) };
}

/** The install command for each package manager, highlighted on the server so it paints in colour. */
export async function InstallTabs({ className }: { className?: string }) {
	const [npm, pnpm, yarn, bun] = await Promise.all([
		highlightInstall("npm"),
		highlightInstall("pnpm"),
		highlightInstall("yarn"),
		highlightInstall("bun"),
	]);
	// `satisfies` fails the type check when a package manager is added but not highlighted here.
	const commands = { npm, pnpm, yarn, bun } satisfies Record<
		PackageManager,
		InstallCommand
	>;
	return <InstallTabsView className={className} commands={commands} />;
}
