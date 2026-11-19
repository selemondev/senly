import { Button } from "@senly/ui/button";
import { Skeleton } from "@senly/ui/skeleton";
import { useLayoutEffect, useState } from "react";

import { CommandHint } from "../components/command-hint";
import { ConnectorError } from "../lib/connector";
import {
	CONNECTOR_COPY,
	explainDomainError,
	RECONNECT_INSTRUCTION,
	UNEXPLAINED_FAILURE_COPY,
} from "../lib/domain-errors";
import { DEV_INSTALLERS, STUDIO_RUNNERS } from "../lib/package-manager";
import { useConnectionCheck } from "./use-connection-check";

export const STUDIO_ARGS = "@senly/studio ./src/billing.ts";

const RetryActions = ({
	onRetry,
	onUnpair,
}: {
	onRetry: () => Promise<void>;
	onUnpair: () => void;
}) => {
	const [mountedAt] = useState(() => new Date());
	const { checking, lastCheck, check } = useConnectionCheck(async () => {
		await onRetry();
		return null;
	});
	const checkedAt = lastCheck?.at ?? mountedAt;

	return (
		<>
			<div className="studio-state__actions">
				<Button
					pending={checking}
					onClick={() => {
						void check();
					}}
				>
					Retry connection
				</Button>
				<Button variant="outline" onClick={onUnpair}>
					Forget pairing
				</Button>
			</div>
			<p className="studio-state__hint" role="status">
				Last checked at {checkedAt.toLocaleTimeString()}.
			</p>
		</>
	);
};

export const ConnectorLoading = () => (
	<div className="studio-state" aria-busy="true">
		<Skeleton className="studio-state__skeleton" />
		<Skeleton className="studio-state__skeleton" />
		<Skeleton className="studio-state__skeleton studio-state__skeleton--short" />
	</div>
);

export const NotPairedState = () => {
	useLayoutEffect(() => {
		document.title = "Pair with a local connector · Senly Studio";
	}, []);
	return (
		<div className="studio-state">
			<h1 className="studio-state__title">Pair with a local connector</h1>
			<p className="studio-state__body">{RECONNECT_INSTRUCTION}</p>
			<CommandHint args={STUDIO_ARGS} prefixes={STUDIO_RUNNERS} />
			<p className="studio-state__hint">
				The pairing token never leaves this machine and changes on every
				connector run.
			</p>
		</div>
	);
};

export const ConnectorErrorState = ({
	error,
	onRetry,
	onUnpair,
	baseUrl,
}: {
	error: Error;
	onRetry: () => Promise<void>;
	onUnpair: () => void;
	baseUrl: string;
}) => {
	const kind = error instanceof ConnectorError ? error.kind : null;
	const copy = kind === null ? UNEXPLAINED_FAILURE_COPY : CONNECTOR_COPY[kind];
	const heading =
		kind === "unreachable" ? `No connector at ${baseUrl}` : copy.title;
	useLayoutEffect(() => {
		document.title = `${heading} · Senly Studio`;
	}, [heading]);

	if (kind === "unauthorized") {
		return (
			<div className="studio-state">
				<h1 className="studio-state__title">{heading}</h1>
				<p className="studio-state__body">{copy.body}</p>
				<Button onClick={onUnpair}>Forget pairing</Button>
			</div>
		);
	}

	if (kind === "forbidden") {
		return (
			<div className="studio-state">
				<h1 className="studio-state__title">{heading}</h1>
				<p className="studio-state__body">{copy.body}</p>
			</div>
		);
	}

	if (kind === "unreachable") {
		return (
			<div className="studio-state">
				<h1 className="studio-state__title">{heading}</h1>
				<p className="studio-state__body">{copy.body}</p>
				<CommandHint args={STUDIO_ARGS} prefixes={STUDIO_RUNNERS} />
				<p className="studio-state__hint">
					If the connector is running, allow local network access when Chrome
					asks, then retry.
				</p>
				<RetryActions onRetry={onRetry} onUnpair={onUnpair} />
			</div>
		);
	}

	return (
		<div className="studio-state">
			<h1 className="studio-state__title">{heading}</h1>
			<p className="studio-state__body">{copy.body}</p>
			{kind === "protocol" && (
				<CommandHint args="@senly/studio@latest" prefixes={DEV_INSTALLERS} />
			)}
			<p className="studio-state__hint">{error.message}</p>
			<RetryActions onRetry={onRetry} onUnpair={onUnpair} />
		</div>
	);
};

export const ConnectionLostBanner = ({
	error,
	onRetry,
	onUnpair,
}: {
	error: Error;
	onRetry: () => Promise<Error | null>;
	onUnpair: () => void;
}) => {
	const kind = error instanceof ConnectorError ? error.kind : null;
	const copy = explainDomainError(error);
	const { checking, check } = useConnectionCheck(onRetry);

	return (
		<div className="studio-connection-banner" role="alert">
			<p className="studio-connection-banner__text">
				<strong>{copy.title}.</strong> {copy.body}
			</p>
			{kind === "forbidden" ? null : kind === "unauthorized" ? (
				<Button variant="outline" size="xs" onClick={onUnpair}>
					Forget pairing
				</Button>
			) : (
				<Button
					variant="outline"
					size="xs"
					pending={checking}
					onClick={() => {
						void check();
					}}
				>
					Retry connection
				</Button>
			)}
		</div>
	);
};
