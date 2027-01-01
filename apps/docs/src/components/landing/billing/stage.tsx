"use client";

import {
	lazy,
	Suspense,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	type ComponentType,
	type FocusEvent,
	type KeyboardEvent,
} from "react";

import { useExampleCurrency } from "@/components/docs/example-currency";
import { cn } from "@/components/landing/kit/cn";
import { FrameDots } from "@/components/landing/kit/frame";
import { usePlayback } from "@/components/landing/kit/use-playback";
import { useSwap } from "@/components/landing/kit/use-swap";
import { billingExamples } from "@/lib/landing-prices";

import { OneTimeScene } from "./scenes/one-time";
import type { SceneProps } from "./scenes/scene-kit";
import { Switcher, tabId } from "./switcher";

const SubscriptionsScene = lazy(() =>
	import("./scenes/subscriptions").then((m) => ({
		default: m.SubscriptionsScene,
	})),
);
const UsageScene = lazy(() =>
	import("./scenes/usage").then((m) => ({ default: m.UsageScene })),
);
const SeatsScene = lazy(() =>
	import("./scenes/seats").then((m) => ({ default: m.SeatsScene })),
);
const AgentsScene = lazy(() =>
	import("./scenes/agents").then((m) => ({ default: m.AgentsScene })),
);

const SCENES = {
	"one-time": OneTimeScene,
	subscriptions: SubscriptionsScene,
	usage: UsageScene,
	seats: SeatsScene,
	agents: AgentsScene,
} satisfies Record<string, ComponentType<SceneProps>>;

type BillingModelId = keyof typeof SCENES;

const EXPECTED_MS: Record<BillingModelId, number> = {
	"one-time": 7000,
	subscriptions: 22_400,
	usage: 20_800,
	seats: 19_300,
	agents: 57_700,
};

const WAITING_PROGRESS = 0.95;
const FINISH_MS = 250;
const MIN_CAP_MS = 20_000;

export interface BillingModel {
	id: BillingModelId;
	label: string;
	file: string;
	summary: string;
	html: (
		| { text: string }
		| { field: keyof ReturnType<typeof billingExamples> }
	)[];
}

export function BillingStage({
	models: sources,
}: {
	models: readonly BillingModel[];
}) {
	const currency = useExampleCurrency();
	const models = useMemo(() => {
		const values = billingExamples(currency);
		return sources.map(({ html, ...model }) => ({
			...model,
			html: html
				.map((part) => ("field" in part ? values[part.field] : part.text))
				.join(""),
		}));
	}, [sources, currency]);
	const baseId = useId();
	const panelId = `${baseId}-panel`;
	const rootRef = useRef<HTMLDivElement>(null);
	const progressRef = useRef<HTMLSpanElement>(null);
	const codeRef = useRef<HTMLDivElement>(null);
	const elapsed = useRef(0);
	const finished = useRef(0);
	const [index, setIndex] = useState(0);
	const [mountedScenes, setMountedScenes] = useState<Set<BillingModelId>>(
		() => new Set<BillingModelId>(["one-time"]),
	);
	const [doneId, setDoneId] = useState<BillingModelId | null>(null);
	const [stopped, setStopped] = useState(false);
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const [moreBelow, setMoreBelow] = useState(false);
	const panelRef = useRef<HTMLDivElement>(null);
	const { active, reduced } = usePlayback(rootRef);
	const [panelInView, setPanelInView] = useState(false);
	const autoplay = !stopped && !reduced;
	const held = hovered || focused;
	const current = models[index] ?? models[0]!;
	const centerPreview =
		current.id === "usage" ||
		current.id === "seats" ||
		current.id === "subscriptions";
	const done = autoplay && doneId === current.id;
	const sceneActive = stopped ? panelInView : active;

	useEffect(() => {
		if (!panelInView) return;
		const timer = setTimeout(() => {
			void import("./scenes/subscriptions");
			void import("./scenes/usage");
			void import("./scenes/seats");
			void import("./scenes/agents");
		}, 150);
		return () => clearTimeout(timer);
	}, [panelInView]);

	useEffect(() => {
		setMountedScenes((prev) => {
			if (prev.has(current.id)) return prev;
			const next = new Set(prev);
			next.add(current.id);
			return next;
		});
	}, [current.id]);

	useEffect(() => {
		const panel = panelRef.current;
		if (!panel) return;
		const observer = new IntersectionObserver(([entry]) =>
			setPanelInView(entry?.isIntersecting ?? false),
		);
		observer.observe(panel);
		return () => observer.disconnect();
	}, []);

	const onDone = useMemo(
		() => new Map(models.map((model) => [model.id, () => setDoneId(model.id)])),
		[models],
	);

	useEffect(() => {
		finished.current = 0;
		if (done) return;
		elapsed.current = 0;
		if (progressRef.current) progressRef.current.style.transform = "scaleX(0)";
	}, [current.id, done]);

	useEffect(() => {
		if (!autoplay || !active) return;
		const expected = EXPECTED_MS[current.id];
		const cap = Math.max(expected * 2, MIN_CAP_MS);
		let frame = 0;
		let last: number | undefined;
		const tick = (now: number) => {
			const delta = last === undefined ? 0 : Math.max(0, now - last);
			last = now;
			elapsed.current += delta;
			if (!done && elapsed.current >= cap) {
				setDoneId(current.id);
				return;
			}
			if (done && !held) finished.current += delta;
			const waiting =
				WAITING_PROGRESS * Math.min(elapsed.current / expected, 1);
			const finish = Math.min(finished.current / FINISH_MS, 1);
			if (progressRef.current)
				progressRef.current.style.transform = `scaleX(${waiting + (1 - waiting) * finish})`;
			if (finish >= 1) {
				setDoneId(null);
				setIndex((value) => (value + 1) % models.length);
				return;
			}
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [autoplay, active, held, current.id, done, models.length]);

	function select(next: number) {
		setStopped(true);
		setIndex(next);
	}

	function updateFade() {
		const code = codeRef.current;
		if (!code) return;
		setMoreBelow(code.scrollTop + code.clientHeight < code.scrollHeight - 1);
	}

	const { shown, leaving, phase } = useSwap(current, (a, b) => a.id === b.id, {
		mustHide: () => (codeRef.current?.scrollTop ?? 0) > 0,
		onSwap: () => {
			if (codeRef.current) codeRef.current.scrollTop = 0;
		},
	});

	useEffect(() => {
		const code = codeRef.current;
		if (!code) return;
		const observer = new ResizeObserver(updateFade);
		observer.observe(code);
		return () => observer.disconnect();
	}, [shown.id]);

	function onBlur(event: FocusEvent<HTMLDivElement>) {
		if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
	}

	function onSceneKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (!["Tab", "Shift", "Control", "Alt", "Meta"].includes(event.key))
			setStopped(true);
	}

	return (
		<div
			ref={rootRef}
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onFocus={() => setFocused(true)}
			onBlur={onBlur}
			className="flex flex-col gap-6 md:gap-8"
		>
			<Switcher
				baseId={baseId}
				panelId={panelId}
				items={models}
				index={index}
				onSelect={select}
				progressRef={progressRef}
				showProgress={autoplay}
			/>

			<div
				ref={panelRef}
				id={panelId}
				role="tabpanel"
				aria-labelledby={tabId(baseId, current.id)}
				data-model={current.id}
				className="grid overflow-hidden rounded-2xl bg-fd-card shadow-[0_0_0_1px_rgb(19_19_22/8%),0_1px_2px_-1px_rgb(19_19_22/6%),0_12px_32px_-16px_rgb(19_19_22/14%)] lg:h-[620px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] dark:shadow-[0_0_0_1px_rgb(255_255_255/10%),0_1px_2px_rgb(0_0_0/40%),0_24px_48px_-24px_rgb(0_0_0/70%)]"
			>
				<div className="code-window flex min-h-0 min-w-0 flex-col bg-[#16161a] text-[#e1e4e8] dark:bg-[#1c1c21]">
					<div className="flex min-h-11 items-center gap-3 border-b border-white/10 px-4 text-white/60">
						<FrameDots />
						<span className="grid min-w-0 font-mono text-xs">
							{leaving ? (
								<span
									aria-hidden="true"
									className="code-leaving [grid-area:1/1] truncate"
								>
									{leaving.file}
								</span>
							) : null}
							<span
								data-phase={phase}
								className="code-swap [grid-area:1/1] truncate"
							>
								{shown.file}
							</span>
						</span>
					</div>
					<div className="relative flex min-h-0 flex-1 flex-col">
						<div
							ref={codeRef}
							role="region"
							aria-label={`${current.file} source`}
							tabIndex={0}
							onScroll={updateFade}
							className="scrollbar-subtle max-h-[28rem] min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset lg:max-h-none"
						>
							<div className="grid grid-cols-[minmax(0,1fr)]">
								{leaving ? (
									<div
										aria-hidden="true"
										inert
										className="code-leaving [grid-area:1/1] min-w-0"
										dangerouslySetInnerHTML={{ __html: leaving.html }}
									/>
								) : null}
								<div
									data-phase={phase}
									className="code-window__code [grid-area:1/1] min-w-0"
									dangerouslySetInnerHTML={{ __html: shown.html }}
								/>
							</div>
						</div>
						<div
							aria-hidden="true"
							className={cn(
								"pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-[#16161a] to-transparent transition-opacity duration-200 motion-reduce:transition-none dark:from-[#1c1c21]",
								moreBelow ? "opacity-100" : "opacity-0",
							)}
						/>
					</div>
				</div>

				<div
					data-theme="light"
					className={cn(
						"flex min-h-0 min-w-0 flex-col gap-5 border-t border-fd-border bg-[color-mix(in_srgb,var(--color-fd-muted)_40%,var(--color-fd-card))] p-5 text-fd-foreground sm:p-6 lg:overflow-y-auto lg:border-t-0 lg:border-l",
						centerPreview &&
							"grid grid-rows-[minmax(0,1fr)] max-sm:px-3 lg:py-4",
					)}
				>
					<p
						className={cn(
							"grid text-[13px] text-pretty text-fd-muted-foreground",
							centerPreview && "w-full self-start text-center [grid-area:1/1]",
						)}
					>
						{models.map((model) => (
							<span
								key={model.id}
								aria-hidden={model.id === current.id ? undefined : true}
								className={cn(
									"[grid-area:1/1] transition-opacity duration-200 motion-reduce:transition-none",
									model.id === current.id ? "opacity-100" : "opacity-0",
								)}
							>
								{model.summary}
							</span>
						))}
					</p>
					<div
						onPointerDown={() => setStopped(true)}
						onKeyDown={onSceneKeyDown}
						className={cn(
							"grid min-h-0 flex-1 items-start lg:items-center",
							centerPreview &&
								"grid-rows-[minmax(0,1fr)] items-center [grid-area:1/1] max-lg:py-14",
						)}
					>
						{models.map((model) => {
							const Scene = SCENES[model.id];
							const open = model.id === current.id;
							const shouldRender = open || mountedScenes.has(model.id);
							return (
								<div
									key={model.id}
									aria-hidden={open ? undefined : true}
									inert={!open}
									data-model-scene={model.id}
									data-active={open ? "" : undefined}
									className="billing-stage__scene [grid-area:1/1] flex min-w-0 justify-center"
								>
									{shouldRender ? (
										<Suspense fallback={null}>
											<Scene
												active={open && sceneActive && !done}
												onDone={open ? onDone.get(model.id) : undefined}
											/>
										</Suspense>
									) : null}
								</div>
							);
						})}
					</div>
				</div>
			</div>
		</div>
	);
}
