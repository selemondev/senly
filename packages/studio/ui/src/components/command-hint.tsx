import { CopyButton } from "@senly/ui/react/copy-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@senly/ui/react/tabs";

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
	const words = command.split(" ");
	const envCount = words.findIndex((word) => !/^[A-Z_][A-Z0-9_]*=/.test(word));
	const env = words.slice(0, envCount).join(" ");
	const bin = words[envCount];
	const rest = words.slice(envCount + 1).join(" ");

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
							{env !== "" && (
								<span className="studio-command__args">{`${env} `}</span>
							)}
							<span className="studio-command__bin">{bin}</span>
							<span className="studio-command__args">{` ${rest}`}</span>
						</code>
					</pre>
					<CopyButton value={command} subject="command" />
				</div>
			</TabsContent>
		</Tabs>
	);
};
