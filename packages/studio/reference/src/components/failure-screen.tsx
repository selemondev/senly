import { buttonVariants } from "fumadocs-ui/components/ui/button";
import type { ReactNode } from "react";

import { ConnectorError } from "../lib/connector.ts";
import { StateScreen } from "./state-screen.tsx";

export const STUDIO_COMMAND = "bunx @senly/studio ./src/senly.ts";

/** Maps each connector failure to the step the reader must take to recover. */
export const FailureScreen = (props: {
	error: unknown;
	onForgetToken: () => void;
	onOpenCurrent?: () => void;
}) => {
	if (!(props.error instanceof ConnectorError)) {
		return (
			<StateScreen
				title="The API reference failed to load"
				tone="error"
				detail={
					props.error instanceof Error
						? (props.error.stack ?? props.error.message)
						: String(props.error)
				}
			>
				<p>Reload the page to try again.</p>
			</StateScreen>
		);
	}

	const { failure } = props.error;

	if (failure.kind === "unreachable") {
		return (
			<StateScreen
				title="Senly Studio is not running"
				tone="warning"
				detail={failure.detail}
			>
				<p>
					Run Senly Studio in your Senly project, then open the API reference
					link it prints:
				</p>
				<pre className="overflow-x-auto rounded-lg bg-fd-muted p-3 font-mono text-xs">
					{STUDIO_COMMAND}
				</pre>
			</StateScreen>
		);
	}

	if (failure.kind === "unauthorized") {
		return (
			<StateScreen
				title="This link is from an earlier Studio run"
				tone="warning"
				action={<Action onClick={props.onForgetToken}>Forget this link</Action>}
			>
				<p>
					Senly Studio prints a new API reference link each time it starts, and
					older links stop working. Open the link from the run that is open now.
				</p>
			</StateScreen>
		);
	}

	if (failure.kind === "invalid-version") {
		return (
			<StateScreen
				title="Unknown API version"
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
					{failure.version === "" ? (
						"This instance has no API version with that name."
					) : (
						<>
							This instance has no API version <code>{failure.version}</code>.
						</>
					)}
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
					The OpenAPI document does not match the shape this reference reads.
					Senly and Senly Studio are probably on different releases; update both
					to the same one.
				</p>
			</StateScreen>
		);
	}

	return (
		<StateScreen
			title={`The API reference failed to load (HTTP ${failure.status})`}
			tone="error"
			detail={failure.detail}
		>
			<p>Reload the page to try again.</p>
		</StateScreen>
	);
};

const Action = (props: { onClick: () => void; children: ReactNode }) => (
	<button
		type="button"
		onClick={props.onClick}
		className={`${buttonVariants({ variant: "primary" })} px-3 py-1.5`}
	>
		{props.children}
	</button>
);
