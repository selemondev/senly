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

import { FailureScreen, StudioCommand } from "./components/failure-screen.tsx";
import { RenderErrorBoundary } from "./components/render-error.tsx";
import { Sidebar } from "./components/sidebar.tsx";
import { StateScreen } from "./components/state-screen.tsx";
import { VersionSelect } from "./components/version-select.tsx";
import {
	type ApiVersionList,
	fetchDocument,
	fetchVersions,
} from "./lib/connector.ts";
import { setPlaygroundConnector } from "./lib/event-stream.ts";
import {
	buildReferenceModel,
	type ReferenceOperationKind,
} from "./lib/operations.ts";
import {
	capturePairingFromBrowser,
	clearPairing,
	type Pairing,
} from "./lib/pairing.ts";
import { usePlaygroundAuthorization } from "./lib/playground-authorization.ts";
import { type ReferenceRoute, useRoute } from "./lib/routing.ts";
import { useStatusCodeTags } from "./lib/status-tags.ts";
import { useAsync } from "./lib/use-async.ts";
import { OpenAPIPage } from "./openapi.ts";

export const App = () => {
	const [pairing, setPairing] = useState<Pairing | null>(
		capturePairingFromBrowser,
	);

	const forgetToken = useCallback(() => {
		clearPairing(window.sessionStorage);
		setPairing(null);
	}, []);

	useEffect(() => {
		const onHashChange = (): void => {
			const captured = capturePairingFromBrowser();
			if (captured !== null) setPairing(captured);
		};
		window.addEventListener("hashchange", onHashChange);
		return () => window.removeEventListener("hashchange", onHashChange);
	}, []);

	return (
		<RootProvider search={{ enabled: false }}>
			{pairing === null ? (
				<StateScreen
					title="Open the API reference from Senly Studio"
					tone="neutral"
				>
					<p>
						Run Senly Studio in your Senly project, then open the API reference
						link it prints:
					</p>
					<StudioCommand />
				</StateScreen>
			) : (
				<Reference pairing={pairing} onForgetToken={forgetToken} />
			)}
		</RootProvider>
	);
};

const Reference = (props: { pairing: Pairing; onForgetToken: () => void }) => {
	const { route, navigate } = useRoute();

	useEffect(() => {
		setPlaygroundConnector(props.pairing);
		return () => setPlaygroundConnector(null);
	}, [props.pairing]);

	const versions = useAsync(
		`versions:${props.pairing.port}:${props.pairing.token}`,
		() => fetchVersions(props.pairing),
	);
	usePlaygroundAuthorization(props.pairing);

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
	const version = props.route.version ?? props.versions.current;

	const document = useAsync(`schema:${props.pairing.token}:${version}`, () =>
		fetchDocument(props.pairing, version),
	);

	const model = useMemo(
		() =>
			document.value === null
				? null
				: buildReferenceModel(document.value.document),
		[document.value],
	);

	const { navigate, route } = props;
	const openCurrent = useCallback(() => {
		navigate({ operationId: route.operationId, version: null });
	}, [navigate, route.operationId]);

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
				title={document.value.document.info.title}
				caption={referenceCaption(model.endpointCount, model.webhookCount)}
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
							navigate({
								operationId: route.operationId,
								version: next === props.versions.current ? null : next,
							});
						}}
					/>
				}
			/>
			<main className="relative min-h-0 min-w-0 flex-1 overflow-y-auto max-md:peer-data-open:hidden">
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
						bundled={document.value.bundled}
						kind={selected.kind}
						path={selected.path}
						method={selected.method}
						title={selected.title}
						titleRef={titleRef}
						key={`${version}:${selected.id}`}
					/>
				)}
			</main>
		</div>
	);
};

const countLabel = (count: number, one: string, many: string): string =>
	`${count} ${count === 1 ? one : many}`;

const referenceCaption = (endpoints: number, webhooks: number): string => {
	const operations = countLabel(endpoints, "operation", "operations");
	return webhooks === 0
		? operations
		: `${operations} · ${countLabel(webhooks, "webhook", "webhooks")}`;
};

const OperationView = (props: {
	bundled: Document;
	kind: ReferenceOperationKind;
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
					<span className="uppercase">{props.method}</span>{" "}
					{props.kind === "webhook" ? "webhook" : props.path}
				</p>
			</header>
			<RenderErrorBoundary
				method={props.method}
				path={props.path}
				key={`${props.method}:${props.path}`}
			>
				<div className="prose">
					<OpenAPIPage
						payload={{ bundled: props.bundled }}
						{...(props.kind === "webhook"
							? { webhooks: [{ name: props.path, method: props.method }] }
							: { operations: [{ path: props.path, method: props.method }] })}
						showTitle={false}
						showDescription={false}
					/>
				</div>
			</RenderErrorBoundary>
		</article>
	);
};
