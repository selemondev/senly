import { Button } from "@senly/ui/button";
import { Skeleton } from "@senly/ui/skeleton";

import { ConnectorError } from "../lib/connector";

const CommandHint = ({ command }: { command: string }) => (
	<pre className="studio-state__command" translate="no">
		{command}
	</pre>
);

export const ConnectorLoading = () => (
	<div className="studio-state" aria-busy="true">
		<Skeleton className="studio-state__skeleton" />
		<Skeleton className="studio-state__skeleton" />
		<Skeleton className="studio-state__skeleton studio-state__skeleton--short" />
	</div>
);

/** Shown before any pairing exists: nothing to talk to yet. */
export const NotPairedState = () => (
	<div className="studio-state">
		<h1 className="studio-state__title">Pair with a local connector</h1>
		<p className="studio-state__body">
			Studio talks to a connector running next to your app. Start it in your
			project, then open the pairing link it prints.
		</p>
		<CommandHint command="bunx @senly/studio ./src/senly.ts" />
		<p className="studio-state__hint">
			The link carries the pairing token in its fragment, so it never reaches
			our servers. The token changes on every connector run.
		</p>
	</div>
);

export const ConnectorErrorState = ({
	error,
	onRetry,
	onUnpair,
	baseUrl,
}: {
	error: Error;
	onRetry: () => void;
	onUnpair: () => void;
	baseUrl: string;
}) => {
	const kind = error instanceof ConnectorError ? error.kind : "protocol";

	if (kind === "unauthorized") {
		return (
			<div className="studio-state">
				<h1 className="studio-state__title">This pairing expired</h1>
				<p className="studio-state__body">
					The connector rotates its token every run, so a restarted connector
					invalidates the old link. Open the pairing link the running connector
					printed.
				</p>
				<Button onClick={onUnpair}>Forget this pairing</Button>
			</div>
		);
	}

	if (kind === "forbidden") {
		return (
			<div className="studio-state">
				<h1 className="studio-state__title">Origin not allowed</h1>
				<p className="studio-state__body">
					The connector only answers the hosted Studio origin and its own
					loopback address. This page is served from somewhere else, so its
					requests are refused by design.
				</p>
			</div>
		);
	}

	if (kind === "unreachable") {
		return (
			<div className="studio-state">
				<h1 className="studio-state__title">No connector at {baseUrl}</h1>
				<p className="studio-state__body">
					Start the connector in your project, or re-pair if it moved to another
					port.
				</p>
				<CommandHint command="bunx @senly/studio ./src/senly.ts" />
				<p className="studio-state__hint">
					If it is running, your browser may be holding the local-network
					permission: Chrome asks once per site before a public page may reach
					127.0.0.1. Allow it and retry.
				</p>
				<div className="studio-state__actions">
					<Button onClick={onRetry}>Retry connection</Button>
					<Button variant="outline" onClick={onUnpair}>
						Forget this pairing
					</Button>
				</div>
			</div>
		);
	}

	return (
		<div className="studio-state">
			<h1 className="studio-state__title">Unexpected connector response</h1>
			<p className="studio-state__body">{error.message}</p>
			<div className="studio-state__actions">
				<Button onClick={onRetry}>Retry connection</Button>
				<Button variant="outline" onClick={onUnpair}>
					Forget this pairing
				</Button>
			</div>
		</div>
	);
};
