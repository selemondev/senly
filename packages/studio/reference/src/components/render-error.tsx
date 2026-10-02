import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = {
	method: string;
	path: string;
	children: ReactNode;
};

type State = {
	error: Error | null;
};

/** Catches a renderer throw for one operation so the sidebar and version picker stay usable. */
export class RenderErrorBoundary extends Component<Props, State> {
	state: State = { error: null };

	static getDerivedStateFromError(cause: unknown): State {
		return {
			error: cause instanceof Error ? cause : new Error(String(cause)),
		};
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		// The panel has no room for the component stack, so log it for bug reports.
		console.error(
			`[senly reference] rendering ${this.props.method} ${this.props.path} failed`,
			error,
			info.componentStack,
		);
	}

	render() {
		const { error } = this.state;

		if (error === null) {
			return this.props.children;
		}

		return (
			<div className="rounded-xl border border-fd-border bg-fd-card p-6 shadow-sm">
				<h2 className="text-lg font-semibold text-fd-error">
					This operation could not be rendered
				</h2>
				<div className="mt-2 space-y-3 text-sm text-fd-muted-foreground">
					<p>
						The reference renderer threw while building the page for{" "}
						<code className="font-mono">
							<span className="uppercase">{this.props.method}</span>{" "}
							{this.props.path}
						</code>
						. Every other endpoint still works — pick one from the sidebar.
					</p>
				</div>
				<pre className="mt-4 max-h-48 overflow-auto rounded-lg bg-fd-muted p-3 text-xs whitespace-pre-wrap text-fd-muted-foreground">
					{error.message}
				</pre>
				{error.stack !== undefined && (
					<details className="mt-4 text-xs text-fd-muted-foreground">
						<summary className="cursor-pointer select-none">
							Stack trace
						</summary>
						<pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-fd-muted p-3 whitespace-pre-wrap">
							{error.stack}
						</pre>
					</details>
				)}
			</div>
		);
	}
}
