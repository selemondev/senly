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
	// Runs before any other hook so the credentials are banked and stripped
	// from the address bar on the very first render.
	const [pairing, setPairing] = useState<Pairing | null>(
		capturePairingFromBrowser,
	);

	const forgetToken = useCallback(() => {
		clearPairing(window.sessionStorage);
		setPairing(null);
	}, []);

	// Following a fresh pairing link from an already-open reference is a
	// hash-only navigation: the document never reloads, so without this the
	// page keeps showing "not paired" (or a stale 401) while the address bar
	// carries perfectly good credentials.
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
			// No search index exists for a runtime-fetched document, and the base
			// provider's default would mount a fetcher against a route this app
			// does not serve.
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

/**
 * Stage one: which versions exist, and which one this instance pins. Splitting
 * it from the document fetch keeps `version` a plain string below, so no
 * downstream hook has to defend against "not known yet".
 */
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

/**
 * Stage two: the document for the selected version, plus the shell around it.
 */
const VersionedReference = (props: {
	pairing: Pairing;
	versions: ApiVersionList;
	route: ReferenceRoute;
	navigate: (next: ReferenceRoute) => void;
	onForgetToken: () => void;
}) => {
	// An absent `version` in the hash means "whatever this instance pins", so a
	// link stays correct after the instance is upgraded.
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
								// The operation id survives a version switch: the same
								// endpoint in another version is the same page. Selecting
								// `current` clears the parameter so the link keeps tracking
								// whatever the instance pins.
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
						// Remount on operation change: Fumadocs keeps per-operation
						// state (selected example, playground input) internally.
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
			{/* The header above stays outside the boundary: when a render fails the
			    reader still needs to see which endpoint they are looking at. The key
			    is derived from the operation itself, so an error can never leak into
			    the next endpoint even if the parent stops remounting this view. */}
			<RenderErrorBoundary
				method={props.method}
				path={props.path}
				key={`${props.method}:${props.path}`}
			>
				<OpenAPIPage
					// SAFETY: the fumadocs `Document` type pins `openapi` to the literal
					// `"3.2.0"`; the renderer accepts any 3.x document and the connector
					// emits `"3.1.0"`, so only the literal is narrower than reality.
					payload={{ bundled: props.document as unknown as Document }}
					operations={[{ path: props.path, method: props.method }]}
					showTitle={false}
					showDescription={false}
				/>
			</RenderErrorBoundary>
		</article>
	);
};
