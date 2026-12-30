import {
	CodeBlockTab,
	CodeBlockTabs,
	CodeBlockTabsList,
	CodeBlockTabsTrigger,
} from "fumadocs-ui/components/codeblock";
import { DynamicCodeBlock } from "fumadocs-ui/components/dynamic-codeblock";
import { buttonVariants } from "fumadocs-ui/components/ui/button";
import type { ReactNode } from "react";

import { PackageManagerLogo } from "../../../ui/src/components/package-manager-logo.tsx";
import {
	isPackageManager,
	PACKAGE_MANAGERS,
	RUNNERS,
	usePackageManager,
} from "../../../ui/src/lib/package-manager.ts";
import { ConnectorError } from "../lib/connector.ts";
import { usesCloudflareAccess } from "../lib/pairing.ts";
import { StateScreen } from "./state-screen.tsx";

export const StudioCommand = () => {
	const [manager, setManager] = usePackageManager();
	return (
		<CodeBlockTabs
			className="my-0"
			value={manager}
			onValueChange={(next) => {
				if (isPackageManager(next)) setManager(next);
			}}
		>
			<CodeBlockTabsList aria-label="Package manager">
				{PACKAGE_MANAGERS.map((item) => (
					<CodeBlockTabsTrigger key={item} value={item}>
						<PackageManagerLogo manager={item} />
						{item}
					</CodeBlockTabsTrigger>
				))}
			</CodeBlockTabsList>
			<CodeBlockTab value={manager}>
				<DynamicCodeBlock
					lang="bash"
					code={`NODE_ENV=development ${RUNNERS[manager]} @senly/studio ./src/billing.ts`}
					codeblock={{ translate: "no" }}
				/>
			</CodeBlockTab>
		</CodeBlockTabs>
	);
};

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

	if (
		usesCloudflareAccess() &&
		(failure.kind === "unreachable" || failure.kind === "unauthorized")
	) {
		return (
			<StateScreen
				title={
					failure.kind === "unauthorized"
						? "Studio requires owner access"
						: "Studio cannot reach the connector"
				}
				tone="warning"
				action={
					<Action onClick={() => window.location.reload()}>Reload page</Action>
				}
			>
				<p>
					{failure.kind === "unauthorized"
						? "Reload the page to sign in with Cloudflare Access."
						: "Make sure the production connector is running, then reload the page."}
				</p>
			</StateScreen>
		);
	}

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
				<StudioCommand />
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
