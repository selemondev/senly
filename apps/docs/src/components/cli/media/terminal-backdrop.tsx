import type { ReactNode } from "react";

export function TerminalBackdrop({
	children,
	reverse = false,
	attached = false,
}: {
	children: ReactNode;
	reverse?: boolean;
	attached?: boolean;
}) {
	return (
		<div
			className={`relative isolate min-w-0 overflow-hidden bg-fd-muted bg-linear-to-br from-[color-mix(in_srgb,var(--senly-color-info)_27%,var(--senly-color-card))] to-[color-mix(in_srgb,var(--senly-color-brand)_25%,var(--senly-color-card))] dark:bg-none ring-1 ring-fd-border ring-inset rounded-[calc(var(--senly-radius-surface)+0.75rem)] p-3 sm:p-8 lg:p-6 xl:p-9 ${attached ? "pt-10 sm:pt-14 lg:pt-14 xl:pt-16" : ""}`}
		>
			<div
				aria-hidden="true"
				className="absolute inset-0 -z-10 bg-[url('/home/cli-texture.webp')] bg-cover bg-center opacity-[.88] saturate-[.45] mix-blend-screen dark:opacity-15"
				style={reverse ? { transform: "rotate(180deg)" } : undefined}
			/>
			{children}
		</div>
	);
}
