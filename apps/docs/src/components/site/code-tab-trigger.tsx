import { CodeBlockTabsTrigger } from "fumadocs-ui/components/codeblock";
import type { ComponentProps } from "react";

import { PACKAGE_MANAGERS } from "../landing/kit/install-command";
import { PackageManagerLogo } from "../landing/kit/package-manager-logo";

/** Code-block tab trigger that puts the package manager's logo before npm/pnpm/yarn/bun labels. */
export function CodeTabTrigger({
	children,
	...props
}: ComponentProps<typeof CodeBlockTabsTrigger>) {
	const manager = PACKAGE_MANAGERS.find((item) => item === props.value);
	if (manager === undefined) {
		return <CodeBlockTabsTrigger {...props}>{children}</CodeBlockTabsTrigger>;
	}
	return (
		<CodeBlockTabsTrigger {...props}>
			<span className="inline-flex items-center gap-1.5">
				<PackageManagerLogo manager={manager} />
				{children}
			</span>
		</CodeBlockTabsTrigger>
	);
}
