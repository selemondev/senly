import { CopyButton } from "@senly/ui/copy-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@senly/ui/tabs";

import {
	isPackageManager,
	PACKAGE_MANAGERS,
	RUNNERS,
	usePackageManager,
} from "../lib/package-manager";
import type { PackageManager } from "../lib/package-manager";
import { PackageManagerLogo } from "./package-manager-logo";

import "./command-hint.css";

export const CommandHint = ({
	args,
	prefixes = RUNNERS,
}: {
	args: string;
	prefixes?: Record<PackageManager, string>;
}) => {
	const [manager, setManager] = usePackageManager();
	const command = `${prefixes[manager]} ${args}`;
	const space = command.indexOf(" ");

	return (
		<Tabs
			className="studio-command"
			value={manager}
			onValueChange={(next) => {
				if (isPackageManager(next)) setManager(next);
			}}
		>
			<TabsList aria-label="Package manager" activateOnFocus>
				{PACKAGE_MANAGERS.map((item) => (
					<TabsTrigger key={item} value={item}>
						<PackageManagerLogo manager={item} />
						{item}
					</TabsTrigger>
				))}
			</TabsList>
			<TabsContent value={manager} tabIndex={-1}>
				<div key={manager} className="studio-command__box">
					<pre className="studio-command__code" translate="no">
						<code>
							<span className="studio-command__bin">
								{command.slice(0, space)}
							</span>
							<span className="studio-command__args">
								{command.slice(space)}
							</span>
						</code>
					</pre>
					<CopyButton value={command} subject="command" />
				</div>
			</TabsContent>
		</Tabs>
	);
};
