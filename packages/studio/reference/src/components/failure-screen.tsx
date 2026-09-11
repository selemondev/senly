import type { ReactNode } from "react";

import { ConnectorError } from "../lib/connector.ts";
import { StateScreen } from "./state-screen.tsx";

const PAIR_COMMAND = "bun run senly-studio ./src/senly.ts";

/**
 * Maps a connector failure onto the recovery the reader has to perform. The
 * distinctions matter: an unreachable connector means "start the process", a
 * rejected token means "re-open the printed URL" (the connector mints a new
 * token on every run), and a malformed document means the generator and this
 * app disagree — none of which the same message would cover.
 */
export const FailureScreen = (props: {
	error: unknown;
	onForgetToken: () => void;
	onOpenCurrent?: () => void;
}) => {
	if (!(props.error instanceof ConnectorError)) {
		return (
			<StateScreen
				title="Something went wrong"
				tone="error"
				detail={
					props.error instanceof Error
						? (props.error.stack ?? props.error.message)
						: String(props.error)
				}
			>
				<p>The reference could not finish loading.</p>
			</StateScreen>
		);
	}

	const { failure } = props.error;

	if (failure.kind === "unreachable") {
		return (
			<StateScreen
				title="Senly Studio connector unreachable"
				tone="warning"
				detail={failure.detail}
			>
				<p>
					Nothing answered on the paired loopback port. Start the connector next
					to your Senly instance and re-open the URL it prints:
				</p>
				<pre className="rounded-lg bg-fd-muted p-3 font-mono text-xs">
					{PAIR_COMMAND}
				</pre>
			</StateScreen>
		);
	}

	if (failure.kind === "unauthorized") {
		return (
			<StateScreen
				title="Studio token rejected"
				tone="warning"
				action={
					<Action onClick={props.onForgetToken}>Forget this token</Action>
				}
			>
				<p>
					The connector mints a new token every run, so a token from an earlier
					run is refused. Re-open the <code>Dev UI pairing</code> URL the
					current connector printed, then reload.
				</p>
			</StateScreen>
		);
	}

	if (failure.kind === "invalid-version") {
		return (
			<StateScreen
				title="Unknown api version"
				tone="warning"
				action={
					props.onOpenCurrent === undefined ? undefined : (
						<Action onClick={props.onOpenCurrent}>
							Open the current version
						</Action>
					)
				}
			>
				<p>
					The schema registry does not know{" "}
					<code>
						{failure.version === "" ? "that version" : failure.version}
					</code>
					, so no document can be generated for it.
				</p>
			</StateScreen>
		);
	}

	if (failure.kind === "malformed") {
		return (
			<StateScreen
				title="Unreadable OpenAPI document"
				tone="error"
				detail={failure.detail}
			>
				<p>
					The connector answered, but the document does not match the shape this
					reference reads. The instance and the reference are probably built
					from different revisions.
				</p>
			</StateScreen>
		);
	}

	return (
		<StateScreen
			title={`Connector answered ${failure.status}`}
			tone="error"
			detail={failure.detail}
		>
			<p>The reference lane rejected the request.</p>
		</StateScreen>
	);
};

const Action = (props: { onClick: () => void; children: ReactNode }) => (
	<button
		type="button"
		onClick={props.onClick}
		className="rounded-md bg-fd-primary px-3 py-1.5 text-sm font-medium text-fd-primary-foreground"
	>
		{props.children}
	</button>
);
