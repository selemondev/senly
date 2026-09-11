import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = {
	method: string;
	path: string;
	children: ReactNode;
};

type State = {
	error: Error | null;
};

/**
 * The document renderer is third-party code fed a document generated
 * elsewhere, so a single unsupported operation can throw mid-render. Without a
 * boundary React unmounts the whole root for that: the reader loses the
 * sidebar and the version picker too, and is left with a blank page. Catching
 * the throw here keeps the shell alive so the next endpoint is one click away,
 * and puts the error where whoever has to fix it can read it.
 */
export class RenderErrorBoundary extends Component<Props, State> {
	state: State = { error: null };

	static getDerivedStateFromError(thrown: unknown): State {
		return {
			error: thrown instanceof Error ? thrown : new Error(String(thrown)),
		};
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		// The panel below shows the reader what broke; this keeps the component
		// stack — which the panel has no room for — in the console for a bug report.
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
