import { InstallTabsView, type InstallSurface } from "./install-tabs-view";
import {
	highlightInstallCommands,
	highlightRunCommands,
} from "./kit/highlight";

/** The command for each package manager, highlighted on the server so it paints in colour. */
export async function InstallTabs({
	className,
	kind = "install",
	surface = "card",
}: {
	className?: string;
	kind?: "install" | "run";
	surface?: InstallSurface;
}) {
	const commands =
		kind === "install"
			? await highlightInstallCommands("@senly/core")
			: await highlightRunCommands("@senly/cli", "init");
	return (
		<InstallTabsView
			className={className}
			commands={commands}
			surface={surface}
		/>
	);
}
