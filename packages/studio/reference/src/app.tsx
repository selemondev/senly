import type { Document, HttpMethods } from "fumadocs-openapi";
import { RootProvider } from "fumadocs-ui/provider/base";
import { useCallback, useEffect, useMemo, useState } from "react";

import { FailureScreen } from "./components/failure-screen.tsx";
import { RenderErrorBoundary } from "./components/render-error.tsx";
import { Sidebar } from "./components/sidebar.tsx";
import { StateScreen } from "./components/state-screen.tsx";
import { VersionSelect } from "./components/version-select.tsx";
import {
	type ApiVersionList,
	fetchDocument,
	fetchVersions,
	type OpenApiDocument,
} from "./lib/connector.ts";
import { buildReferenceModel } from "./lib/operations.ts";
import {
	capturePairingFromBrowser,
	clearPairing,
	type Pairing,
} from "./lib/pairing.ts";
import { type ReferenceRoute, useRoute } from "./lib/routing.ts";
import { useStatusCodeTags } from "./lib/status-tags.ts";
import { useAsync } from "./lib/use-async.ts";
import { OpenAPIPage } from "./openapi.ts";

export const App = () => {
	// Runs first so the token is saved and stripped from the address bar on the first render.
	const [pairing, setPairing] = useState<Pairing | null>(
		capturePairingFromBrowser,
	);

	const forgetToken = useCallback(() => {
		clearPairing(window.sessionStorage);
		setPairing(null);
	}, []);

	// A pairing link opened in an already-open tab only changes the hash, so the page never reloads.
	useEffect(() => {
		const onHashChange = (): void => {
			const captured = capturePairingFromBrowser();
			if (captured !== null) setPairing(captured);
		};
		window.addEventListener("hashchange", onHashChange);
		return () => window.removeEventListener("hashchange", onHashChange);
	}, []);

	return (
		<RootProvider
			// A runtime-fetched document has no search index, and the default would fetch a route this app doesn't serve.
			search={{ enabled: false }}
		>
			{pairing === null ? (
				<StateScreen title="Not paired with a connector" tone="neutral">
					<p>
						The API reference reads the OpenAPI document from a local Senly
						Studio connector. Open the URL the connector printed — it carries
						the pairing token in its fragment:
					</p>
					<pre className="rounded-lg bg-fd-muted p-3 font-mono text-xs">
						http://127.0.0.1:4983/reference/#token=…&amp;port=4983
					</pre>
				</StateScreen>
			) : (
				<Reference pairing={pairing} onForgetToken={forgetToken} />
			)}
		</RootProvider>
	);
};

/** Loads the version list first so `version` below is always a known string. */
const Reference = (props: { pairing: Pairing; onForgetToken: () => void }) => {
	const { route, navigate } = useRoute();

	const versions = useAsync(
		`versions:${props.pairing.port}:${props.pairing.token}`,
		() => fetchVersions(props.pairing),
	);

	if (versions.error !== null) {
		return (
			<FailureScreen
				error={versions.error}
				onForgetToken={props.onForgetToken}
			/>
		);
	}

	if (versions.value === null) {
		return (
			<StateScreen title="Loading the API reference" tone="neutral">
				<p>Asking the connector which api versions it documents…</p>
			</StateScreen>
		);
	}

	return (
		<VersionedReference
			pairing={props.pairing}
			versions={versions.value}
			route={route}
			navigate={navigate}
			onForgetToken={props.onForgetToken}
		/>
	);
};

const VersionedReference = (props: {
	pairing: Pairing;
	versions: ApiVersionList;
	route: ReferenceRoute;
	navigate: (next: ReferenceRoute) => void;
	onForgetToken: () => void;
}) => {
	// No version in the hash means the pinned one, so links stay correct after an upgrade.
	const version = props.route.version ?? props.versions.current;

	const document = useAsync(`schema:${props.pairing.token}:${version}`, () =>
		fetchDocument(props.pairing, version),
	);

	const model = useMemo(
		() =>
			document.value === null ? null : buildReferenceModel(document.value),
		[document.value],
	);

	const { navigate, route } = props;
	const openCurrent = useCallback(() => {
		navigate({ operationId: route.operationId, version: null });
	}, [navigate, route.operationId]);

	if (document.error !== null) {
		return (
			<FailureScreen
				error={document.error}
				onForgetToken={props.onForgetToken}
				onOpenCurrent={props.route.version === null ? undefined : openCurrent}
			/>
		);
	}

	if (document.value === null || model === null) {
		return (
			<StateScreen title="Loading the API reference" tone="neutral">
				<p>Generating the {version} OpenAPI document…</p>
			</StateScreen>
		);
	}

	const selected =
		route.operationId === null
			? model.operations[0]
			: model.byId[route.operationId];

	return (
		<div className="flex h-full w-full bg-fd-background text-fd-foreground">
			<Sidebar
				groups={model.groups}
				selectedOperationId={selected?.id ?? null}
				version={route.version}
				header={
					<div className="space-y-3">
						<div>
							<p className="text-sm font-semibold">
								{document.value.info.title}
							</p>
							<p className="text-xs text-fd-muted-foreground">
								{model.operations.length} operations
							</p>
						</div>
						<VersionSelect
							versions={props.versions.versions}
							value={version}
							current={props.versions.current}
							onChange={(next) => {
								// Keep the operation across versions; picking `current` clears the param so the link tracks the pinned version.
								navigate({
									operationId: route.operationId,
									version: next === props.versions.current ? null : next,
								});
							}}
						/>
					</div>
				}
			/>
			<main className="min-w-0 flex-1 overflow-y-auto">
				{document.pending && (
					<p className="border-b border-fd-border px-8 py-2 text-xs text-fd-muted-foreground">
						Loading {version}…
					</p>
				)}
				{selected === undefined ? (
					<div className="p-8">
						<h1 className="text-lg font-semibold">Operation not found</h1>
						<p className="mt-2 text-sm text-fd-muted-foreground">
							<code>{route.operationId}</code> is not in the{" "}
							<code>{version}</code> document. Pick an endpoint from the
							sidebar.
						</p>
					</div>
				) : (
					<OperationView
						document={document.value}
						path={selected.path}
						method={selected.method}
						title={selected.title}
						// Remount per operation: Fumadocs keeps per-operation state internally.
						key={`${version}:${selected.id}`}
					/>
				)}
			</main>
		</div>
	);
};

const OperationView = (props: {
	document: OpenApiDocument;
	path: string;
	method: HttpMethods;
	title: string;
}) => {
	const contentRef = useStatusCodeTags();

	return (
		<article className="px-8 py-6" ref={contentRef}>
			<header className="mb-6">
				<h1 className="text-2xl font-semibold">{props.title}</h1>
				<p className="mt-1 font-mono text-xs text-fd-muted-foreground">
					<span className="uppercase">{props.method}</span> {props.path}
				</p>
			</header>
			{/* The header stays outside the boundary so a failed render still shows the endpoint.
			    Keying by operation stops an error leaking into the next endpoint. */}
			<RenderErrorBoundary
				method={props.method}
				path={props.path}
				key={`${props.method}:${props.path}`}
			>
				<OpenAPIPage
					// SAFETY: fumadocs types `openapi` as the literal "3.2.0", but the renderer accepts any 3.x document.
					payload={{ bundled: props.document as unknown as Document }}
					operations={[{ path: props.path, method: props.method }]}
					showTitle={false}
					showDescription={false}
				/>
			</RenderErrorBoundary>
		</article>
	);
};
