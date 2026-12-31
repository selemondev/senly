import { Button } from "@senly/ui/react/button";
import { Field, FieldError, FieldLabel } from "@senly/ui/react/field";
import { Input } from "@senly/ui/react/input";
import { Skeleton } from "@senly/ui/react/skeleton";
import { useLayoutEffect, useState } from "react";

import { CommandHint } from "../components/command-hint";
import { useFieldErrors } from "../components/use-field-errors";
import { ConnectorError } from "../lib/connector";
import {
	connectorErrorCopy,
	explainDomainError,
	RECONNECT_INSTRUCTION,
	UNEXPLAINED_FAILURE_COPY,
} from "../lib/domain-errors";
import { DEV_INSTALLERS, STUDIO_RUNNERS } from "../lib/package-manager";
import { parsePairingLink, usesCloudflareAccess } from "../lib/pairing";
import { useConnectionCheck } from "./use-connection-check";

export const STUDIO_ARGS = "@senly/studio ./src/billing.ts";

const SETUP_GUIDE_URL = "https://senly.dev/docs#open-studio";

const pairingLinkError = (link: string): string | undefined => {
	if (link.trim() === "")
		return "Paste the pairing link the connector printed.";
	return parsePairingLink(link) === null
		? "This link has no pairing token. Copy the whole link the connector printed, including the part after #."
		: undefined;
};

const PairingLinkForm = () => {
	const [link, setLink] = useState("");
	const [error, setError] = useFieldErrors(link, pairingLinkError, undefined);
	return (
		<form
			className="studio-pair-form"
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				const pairing = parsePairingLink(link);
				if (pairing === null) {
					setError(pairingLinkError(link));
					event.currentTarget.querySelector("input")?.focus();
					return;
				}
				window.location.hash = `token=${pairing.token}&port=${pairing.port}`;
			}}
		>
			<Field required invalid={error !== undefined}>
				<FieldLabel htmlFor="pairing-link">Pairing link</FieldLabel>
				<div className="studio-pair-form__row">
					<Input
						id="pairing-link"
						aria-required="true"
						type="password"
						autoCapitalize="none"
						value={link}
						spellCheck={false}
						autoComplete="off"
						placeholder="http://127.0.0.1:4983/#token=…&port=4983"
						aria-invalid={error === undefined ? undefined : true}
						aria-describedby={
							error === undefined ? undefined : "pairing-link-error"
						}
						onChange={(event) => setLink(event.target.value)}
					/>
					<Button type="submit">Pair</Button>
				</div>
				{error === undefined ? null : (
					<FieldError id="pairing-link-error" role="alert" match>
						{error}
					</FieldError>
				)}
			</Field>
		</form>
	);
};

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
					data-action-tone="info"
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
			<PairingLinkForm />
			<p className="studio-state__hint">
				The pairing token never leaves this machine and changes on every
				connector run. New to Studio?{" "}
				<a href={SETUP_GUIDE_URL} target="_blank" rel="noopener noreferrer">
					Read the Studio setup guide
				</a>
				.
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
	const copy =
		kind === null ? UNEXPLAINED_FAILURE_COPY : connectorErrorCopy(kind);
	const heading =
		kind === "unreachable" && !usesCloudflareAccess()
			? `No connector at ${baseUrl}`
			: copy.title;
	useLayoutEffect(() => {
		document.title = `${heading} · Senly Studio`;
	}, [heading]);

	if (usesCloudflareAccess()) {
		return (
			<div className="studio-state">
				<h1 className="studio-state__title">{heading}</h1>
				<p className="studio-state__body">{copy.body}</p>
				<Button onClick={() => window.location.reload()}>Reload page</Button>
			</div>
		);
	}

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
			{usesCloudflareAccess() ? (
				<Button
					variant="outline"
					size="xs"
					onClick={() => window.location.reload()}
				>
					Reload page
				</Button>
			) : kind === "forbidden" ? null : kind === "unauthorized" ? (
				<Button variant="outline" size="xs" onClick={onUnpair}>
					Forget pairing
				</Button>
			) : (
				<Button
					data-action-tone="info"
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
