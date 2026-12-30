import { Button } from "@senly/ui/react/button";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { useContext, useEffect, useState } from "react";
import type { ReactElement } from "react";

import { CommandHint } from "../components/command-hint";
import { CONNECTOR_COPY } from "../lib/domain-errors";
import { STUDIO_RUNNERS } from "../lib/package-manager";
import { usesCloudflareAccess } from "../lib/pairing";
import { failedImport } from "../lib/route-chunks";
import { ConnectionContext } from "./connection";
import { STUDIO_ARGS } from "./connection-states";

const STALE_RELOAD_KEY = "senly-studio.stale-chunk-reload";

type ChunkRecovery = "checking" | "updated" | "unreachable";

const reloadPage = (): void => {
	window.location.reload();
};

const originAnswers = async (): Promise<boolean> => {
	try {
		const response = await fetch(window.location.href, {
			method: "HEAD",
			cache: "no-store",
			signal: AbortSignal.timeout(4000),
		});
		return response.ok;
	} catch {
		return false;
	}
};

const ChunkError = ({ failure }: { failure: string }): ReactElement | null => {
	const connection = useContext(ConnectionContext);
	const [recovery, setRecovery] = useState<ChunkRecovery>("checking");

	useEffect(() => {
		let current = true;
		void originAnswers().then((answers) => {
			if (!current) return;
			if (!answers) {
				setRecovery("unreachable");
				return;
			}
			const key = `${STALE_RELOAD_KEY}:${failure}`;
			if (sessionStorage.getItem(key) !== null) {
				setRecovery("updated");
				return;
			}
			sessionStorage.setItem(key, "1");
			reloadPage();
		});
		return () => {
			current = false;
		};
	}, [failure]);

	if (recovery === "checking") return null;

	if (recovery === "updated") {
		return (
			<div className="studio-state">
				<h1 className="studio-state__title" tabIndex={-1}>
					Studio was updated
				</h1>
				<p className="studio-state__body">Reload the page to continue.</p>
				<Button onClick={reloadPage}>Reload page</Button>
			</div>
		);
	}

	if (
		!usesCloudflareAccess() &&
		connection !== null &&
		new URL(connection.client.target).port === window.location.port
	) {
		return (
			<div className="studio-state">
				<h1 className="studio-state__title" tabIndex={-1}>
					{CONNECTOR_COPY.unreachable.title}
				</h1>
				<p className="studio-state__body">{CONNECTOR_COPY.unreachable.body}</p>
				<CommandHint args={STUDIO_ARGS} prefixes={STUDIO_RUNNERS} />
			</div>
		);
	}

	return (
		<div className="studio-state">
			<h1 className="studio-state__title" tabIndex={-1}>
				Studio could not load this page
			</h1>
			<p className="studio-state__body">
				Check the network connection, then reload the page.
			</p>
			<Button onClick={reloadPage}>Reload page</Button>
		</div>
	);
};

export const RouteError = ({ error }: ErrorComponentProps): ReactElement => {
	const failed = error instanceof Error ? failedImport(error) : null;
	if (failed !== null) {
		return <ChunkError key={failed.message} failure={failed.message} />;
	}

	return (
		<div className="studio-state">
			<h1 className="studio-state__title" tabIndex={-1}>
				This page hit an error
			</h1>
			<p className="studio-state__body">
				<code translate="no">
					{error instanceof Error ? error.message : String(error)}
				</code>
			</p>
			<p className="studio-state__body">Reload the page to try again.</p>
			<Button onClick={reloadPage}>Reload page</Button>
		</div>
	);
};
