"use client";

import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { cn } from "@/components/landing/kit/cn";
import { StudioWindow } from "@/components/studio/window";

import type { SchemaEngine } from "./engine-client";
import { SchemaOutput } from "./output";
import type { EngineResponse } from "./protocol";
import { renderOutput, type RenderedOutput } from "./render-output";
import { QUICK_EDITS, STARTER_SOURCE } from "./starter";

import "./playground.css";

const SchemaEditor = lazy(() => import("./editor"));

const DEBOUNCE_MS = 300;
// Starts loading the editor and engine this far before the playground scrolls into view.
const APPROACH_MARGIN = "600px 0px";
const EDITOR_LABEL = "schema.ts";

type EngineError = Extract<EngineResponse, { ok: false }>["error"];
type Status = "snapshot" | "running" | "ready" | "error";

const ERROR_KIND: Record<EngineError["kind"], string> = {
	syntax: "Syntax error",
	schema: "Schema error",
	runtime: "Runtime error",
};

// `aria-disabled` keeps a pressed button focused when the press makes it unavailable; `disabled` drops focus to the page.
const BUTTON_CLASS =
	"inline-flex min-h-8 items-center rounded-md border border-fd-border bg-fd-card px-2.5 text-xs font-medium text-fd-foreground transition-[color,background-color] hover:bg-fd-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fd-ring aria-disabled:pointer-events-none aria-disabled:opacity-50 motion-reduce:transition-none";

function Snapshot({ html }: { html: string }) {
	return (
		<div
			className="schema-playground__code scrollbar-subtle h-full overflow-auto"
			dangerouslySetInnerHTML={{ __html: html }}
		/>
	);
}

function ErrorRow({ error }: { error: EngineError }) {
	const place =
		error.line === undefined
			? null
			: error.column === undefined
				? `Line ${error.line}`
				: `Line ${error.line}, column ${error.column}`;
	return (
		<div className="scrollbar-subtle flex max-h-28 shrink-0 flex-col gap-0.5 overflow-auto border-t border-[var(--senly-color-destructive)] bg-[var(--senly-color-destructive-subtle)] px-4 py-2.5 text-xs text-[var(--senly-color-destructive-subtle-foreground)]">
			<p className="font-medium">
				{ERROR_KIND[error.kind]}
				{place ? <span className="font-normal"> · {place}</span> : null}
			</p>
			<p className="font-mono break-words whitespace-pre-wrap">
				{error.message}
			</p>
		</div>
	);
}

export function PlaygroundClient({
	sourceHtml,
	snapshot,
}: {
	/** The starter source, highlighted, shown until the editor loads. */
	sourceHtml: string;
	/** The starter source's output, shown until the engine answers. */
	snapshot: RenderedOutput;
}) {
	const rootRef = useRef<HTMLDivElement>(null);
	const [near, setNear] = useState(false);
	const [engine, setEngine] = useState<SchemaEngine | null>(null);
	const [source, setSource] = useState(STARTER_SOURCE);
	const [output, setOutput] = useState(snapshot);
	const [error, setError] = useState<EngineError | null>(null);
	const [status, setStatus] = useState<Status>("snapshot");

	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		const observer = new IntersectionObserver(
			([entry]) => {
				if (!entry?.isIntersecting) return;
				setNear(true);
				observer.disconnect();
			},
			{ rootMargin: APPROACH_MARGIN },
		);
		observer.observe(root);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		if (!near) return;
		let created: SchemaEngine | null = null;
		let cancelled = false;
		void import("./engine-client").then(({ createSchemaEngine }) => {
			if (cancelled) return;
			created = createSchemaEngine();
			setEngine(created);
			setStatus((current) => (current === "snapshot" ? "ready" : current));
		});
		return () => {
			cancelled = true;
			created?.dispose();
		};
	}, [near]);

	useEffect(() => {
		if (!engine) return;
		if (source === STARTER_SOURCE) {
			setOutput(snapshot);
			setError(null);
			setStatus("ready");
			return;
		}
		let current = true;
		setStatus("running");
		const timer = setTimeout(async () => {
			let response: EngineResponse;
			try {
				response = await engine.run(source);
			} catch (cause) {
				response = {
					id: 0,
					ok: false,
					error: {
						kind: "runtime",
						message: cause instanceof Error ? cause.message : String(cause),
					},
				};
			}
			if (!current) return;
			if (!response.ok) {
				setError(response.error);
				setStatus("error");
				return;
			}
			const rendered = await renderOutput(response);
			if (!current) return;
			setOutput(rendered);
			setError(null);
			setStatus("ready");
		}, DEBOUNCE_MS);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [engine, source, snapshot]);

	return (
		<div
			ref={rootRef}
			data-schema-playground=""
			data-engine={status}
			className="schema-playground"
		>
			<StudioWindow title="schema.ts">
				<div className="grid grid-cols-[minmax(0,1fr)] lg:h-[38rem] lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
					<div className="flex h-[26rem] min-h-0 flex-col lg:h-full">
						<div
							role="toolbar"
							aria-label="Quick edits"
							className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-fd-border px-3 py-2"
						>
							{QUICK_EDITS.map((edit) => {
								const next = edit.apply(source);
								const unchanged = next === source;
								return (
									<button
										key={edit.id}
										type="button"
										aria-disabled={unchanged || undefined}
										onClick={() => {
											if (!unchanged) setSource(next);
										}}
										className={BUTTON_CLASS}
									>
										{edit.label}
									</button>
								);
							})}
							<button
								type="button"
								aria-disabled={source === STARTER_SOURCE || undefined}
								onClick={() => setSource(STARTER_SOURCE)}
								className={cn(
									BUTTON_CLASS,
									"ml-auto border-transparent bg-transparent text-fd-muted-foreground hover:text-fd-foreground",
								)}
							>
								Reset
							</button>
						</div>
						<div className="schema-playground__editor relative min-h-0 flex-1">
							{near ? (
								<Suspense fallback={<Snapshot html={sourceHtml} />}>
									<SchemaEditor
										value={source}
										onChange={setSource}
										error={error}
										label={EDITOR_LABEL}
									/>
								</Suspense>
							) : (
								<Snapshot html={sourceHtml} />
							)}
						</div>
						<div role="status" aria-live="polite" className="shrink-0">
							{error ? <ErrorRow error={error} /> : null}
						</div>
					</div>
					<div className="h-[24rem] min-h-0 border-t border-fd-border lg:h-full lg:border-t-0 lg:border-l">
						<SchemaOutput output={output} stale={error !== null} />
					</div>
				</div>
			</StudioWindow>
		</div>
	);
}
