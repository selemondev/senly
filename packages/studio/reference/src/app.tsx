import type { Document, HttpMethods } from "fumadocs-openapi";
import { RootProvider } from "fumadocs-ui/provider/base";
import {
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { FailureScreen, STUDIO_COMMAND } from "./components/failure-screen.tsx";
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
				<StateScreen
					title="Open the API reference from Senly Studio"
					tone="neutral"
				>
					<p>
						Run Senly Studio in your Senly project, then open the API reference
						link it prints:
					</p>
					<pre className="overflow-x-auto rounded-lg bg-fd-muted p-3 font-mono text-xs">
						{STUDIO_COMMAND}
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
				<p>Loading API versions…</p>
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

	// The chosen link hides with the panel, so focus lands on the operation's heading once its route is live.
	const titleRef = useRef<HTMLHeadingElement>(null);
	const [titleFocusFor, setTitleFocusFor] = useState<string | null>(null);
	useEffect(() => {
		if (titleFocusFor === null || titleFocusFor !== route.operationId) return;
		titleRef.current?.focus();
		setTitleFocusFor(null);
	}, [titleFocusFor, route.operationId]);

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
				<p>Loading the {version} endpoints…</p>
			</StateScreen>
		);
	}

	const selected =
		route.operationId === null
			? model.operations[0]
			: model.byId[route.operationId];

	return (
		<div className="flex h-full w-full flex-col bg-fd-background text-fd-foreground md:flex-row">
			<Sidebar
				title={document.value.info.title}
				caption={`${model.operations.length} operations`}
				groups={model.groups}
				selectedOperationId={selected?.id ?? null}
				version={route.version}
				onChooseFromPanel={setTitleFocusFor}
				controls={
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
				}
			/>
			<main className="min-h-0 min-w-0 flex-1 overflow-y-auto max-md:peer-data-open:hidden">
				{document.pending && (
					<p className="border-b border-fd-border px-4 py-2 text-xs text-fd-muted-foreground md:px-8">
						Loading {version}…
					</p>
				)}
				{selected === undefined ? (
					<div className="px-4 py-6 md:p-8">
						<h1 className="text-lg font-semibold">Operation not found</h1>
						<p className="mt-2 text-sm text-fd-muted-foreground">
							<code>{route.operationId}</code> is not in the{" "}
							<code>{version}</code> document. Pick an endpoint from the list.
						</p>
					</div>
				) : (
					<OperationView
						document={document.value}
						path={selected.path}
						method={selected.method}
						title={selected.title}
						titleRef={titleRef}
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
	titleRef: RefObject<HTMLHeadingElement | null>;
}) => {
	const contentRef = useStatusCodeTags();

	return (
		<article className="px-4 py-6 md:px-8" ref={contentRef}>
			<header className="mb-6">
				<h1
					ref={props.titleRef}
					tabIndex={-1}
					className="text-2xl font-semibold text-balance"
				>
					{props.title}
				</h1>
				<p className="mt-1 font-mono text-xs [overflow-wrap:anywhere] text-fd-muted-foreground">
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
				{/* Fumadocs spaces its section headings through `prose`, which its docs layout wraps pages in. */}
				<div className="prose">
					<OpenAPIPage
						// SAFETY: fumadocs types `openapi` as the literal "3.2.0", but the renderer accepts any 3.x document.
						payload={{ bundled: props.document as unknown as Document }}
						operations={[{ path: props.path, method: props.method }]}
						showTitle={false}
						showDescription={false}
					/>
				</div>
			</RenderErrorBoundary>
		</article>
	);
};
