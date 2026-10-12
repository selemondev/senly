import { CodeBlockTabsTrigger } from "fumadocs-ui/components/codeblock";
import type { ComponentProps } from "react";

import { FRAMEWORK_CHOICE, FRAMEWORK_LABELS } from "../landing/kit/framework";
import { FrameworkLogo } from "../landing/kit/framework-logo";
import { PACKAGE_MANAGERS } from "../landing/kit/install-command";
import { PackageManagerLogo } from "../landing/kit/package-manager-logo";

export function CodeTabTrigger({
	children,
	...props
}: ComponentProps<typeof CodeBlockTabsTrigger>) {
	const manager = PACKAGE_MANAGERS.find((item) => item === props.value);
	if (manager !== undefined) {
		return (
			<CodeBlockTabsTrigger {...props}>
				<span className="inline-flex items-center gap-1.5">
					<PackageManagerLogo manager={manager} />
					{children}
				</span>
			</CodeBlockTabsTrigger>
		);
	}
	// Framework tabs use the lowercase ids `senly-fw` stores, so the label comes from the id.
	if (FRAMEWORK_CHOICE.is(props.value)) {
		return (
			<CodeBlockTabsTrigger {...props}>
				<span className="inline-flex items-center gap-1.5">
					<FrameworkLogo framework={props.value} />
					{FRAMEWORK_LABELS[props.value]}
				</span>
			</CodeBlockTabsTrigger>
		);
	}
	return <CodeBlockTabsTrigger {...props}>{children}</CodeBlockTabsTrigger>;
}
