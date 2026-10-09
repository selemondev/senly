import type { ReactNode } from "react";

/** Shows a non-document state with a title, an explanation and a next step. */
export const StateScreen = (props: {
	title: string;
	tone: "neutral" | "warning" | "error";
	children: ReactNode;
	detail?: string;
	action?: ReactNode;
}) => {
	// The status-code hues from styles.css: Fumadocs' warning and error tones fall below 4.5:1 on the card.
	const accent = {
		neutral: "text-fd-muted-foreground",
		warning: "text-(--senly-status-4xx)",
		error: "text-(--senly-status-5xx)",
	}[props.tone];

	return (
		<main className="flex h-full w-full items-center justify-center bg-fd-background p-4 md:p-8">
			<div className="w-full max-w-xl rounded-xl border border-fd-border bg-fd-card p-6 shadow-sm">
				<h1 className={`text-lg font-semibold text-balance ${accent}`}>
					{props.title}
				</h1>
				<div className="mt-2 space-y-3 text-sm text-fd-muted-foreground">
					{props.children}
				</div>
				{props.detail !== undefined && (
					<pre className="mt-4 max-h-48 overflow-auto rounded-lg bg-fd-muted p-3 text-xs whitespace-pre-wrap text-fd-muted-foreground">
						{props.detail}
					</pre>
				)}
				{props.action !== undefined && (
					<div className="mt-5">{props.action}</div>
				)}
			</div>
		</main>
	);
};
