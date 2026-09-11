import type { ReactNode } from "react";

/**
 * Every non-document state (unpaired, unreachable, rejected token, malformed
 * document) renders through here so each one carries a title, an explanation
 * and a concrete next step instead of a bare spinner or a thrown error.
 */
export const StateScreen = (props: {
	title: string;
	tone: "neutral" | "warning" | "error";
	children: ReactNode;
	detail?: string;
	action?: ReactNode;
}) => {
	const accent = {
		neutral: "text-fd-muted-foreground",
		warning: "text-fd-warning",
		error: "text-fd-error",
	}[props.tone];

	return (
		<main className="flex h-full w-full items-center justify-center bg-fd-background p-8">
			<div className="w-full max-w-xl rounded-xl border border-fd-border bg-fd-card p-6 shadow-sm">
				<h1 className={`text-lg font-semibold ${accent}`}>{props.title}</h1>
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
