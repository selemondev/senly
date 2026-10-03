"use client";

import {
	AnimatePresence,
	MotionConfig,
	motion,
	type Transition,
} from "motion/react";
import {
	useEffect,
	useMemo,
	useRef,
	useState,
	type CSSProperties,
	type RefObject,
} from "react";

import { cn, usePlayback } from "@/components/landing/kit/client";

import { PluginIcon } from "./plugins-icons";
import {
	DEFAULT_PLUGINS,
	HUB_HEIGHT,
	HUB_WIDTH,
	PLUGINS,
	sourceLines,
	MAX_CODE_LINES,
	type CodeLine,
	type Playground,
	type PluginId,
} from "./plugins-model";
import { PluginsPoster } from "./plugins-poster";
import type PluginsRive from "./plugins-rive";

type HubState = "poster" | "loading" | "live" | "failed";

const DEMO_STEP_MS = 2000;
const DEMO_STATES: readonly (readonly PluginId[])[] = [
	DEFAULT_PLUGINS,
	[...DEFAULT_PLUGINS, "discord"],
	[...DEFAULT_PLUGINS, "discord", "slack"],
];
const FLASH_MS = 1400;
// Long enough for a tile to finish its 500 ms snap and blend, even when another section is active.
const INTERACT_MS = 1200;
const LINE_SPRING: Transition = { type: "spring", stiffness: 520, damping: 40 };
const LABEL_ABOVE: ReadonlySet<PluginId> = new Set(["betterAuth", "github"]);

function useNear(ref: RefObject<Element | null>, margin: string) {
	const [near, setNear] = useState(false);
	useEffect(() => {
		const element = ref.current;
		if (!element || near) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) setNear(true);
			},
			{ rootMargin: margin },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref, margin, near]);
	return near;
}

function Tokens({ line }: { line: CodeLine }) {
	return line.map((token, index) => (
		<span key={index} style={{ color: token.color }}>
			{token.content}
		</span>
	));
}

function HubLabels({
	enabled,
	reduced,
}: {
	enabled: ReadonlySet<PluginId>;
	reduced: boolean;
}) {
	return PLUGINS.map((plugin) => {
		const on = enabled.has(plugin.id);
		const dx = (plugin.on[0] - plugin.off[0]) / HUB_WIDTH;
		const dy = (plugin.on[1] - plugin.off[1]) / HUB_WIDTH;
		const style = {
			left: `${(plugin.off[0] / HUB_WIDTH) * 100}%`,
			top: `${(plugin.off[1] / HUB_HEIGHT) * 100}%`,
			transform: on
				? `translate(calc(${dx} * 100cqw), calc(${dy} * 100cqw))`
				: "translate(0, 0)",
			transitionDuration: reduced ? "0ms" : "500ms",
		} satisfies CSSProperties;
		return (
			<div
				key={plugin.id}
				aria-hidden="true"
				style={style}
				className="pointer-events-none absolute size-0 transition-transform ease-[cubic-bezier(0.16,1,0.3,1)]"
			>
				<span
					className={cn(
						"absolute top-0 left-0 grid place-items-center transition-colors duration-300 [transform:translate(-50%,-50%)_scaleY(0.577)_rotate(45deg)]",
						on ? "text-white" : "text-white/40",
					)}
				>
					<PluginIcon id={plugin.id} className="size-[calc(100cqw*19/640)]" />
				</span>
				<span
					className={cn(
						"absolute left-0 hidden -translate-x-1/2 rounded-full border px-2 py-0.5 text-[11px] leading-4 font-medium whitespace-nowrap backdrop-blur-sm transition-colors duration-300 sm:block",
						LABEL_ABOVE.has(plugin.id)
							? "bottom-[calc(100cqw*42/640)]"
							: "top-[calc(100cqw*52/640)]",
						on
							? "border-brand/35 bg-[#1f1814]/80 text-white"
							: "border-white/10 bg-[#18181c]/80 text-white/50",
					)}
				>
					{plugin.label}
				</span>
			</div>
		);
	});
}

function Toggle({
	id,
	label,
	description,
	on,
	onToggle,
}: {
	id: PluginId;
	label: string;
	description?: string;
	on: boolean;
	onToggle: () => void;
}) {
	const descriptionId = `plugins-toggle-${id}-description`;
	return (
		<button
			type="button"
			aria-pressed={on}
			aria-describedby={description ? descriptionId : undefined}
			onClick={onToggle}
			className={cn(
				"inline-flex min-h-11 items-center gap-2.5 border py-1.5 pr-4 pl-2 text-left text-sm font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-[#18181c] sm:pr-2 sm:pl-3 lg:w-full lg:rounded-xl lg:py-2",
				description ? "rounded-2xl" : "rounded-full",
				on
					? "border-brand/45 bg-brand/[0.08] text-white"
					: "border-white/10 bg-white/[0.02] text-white/60 hover:border-white/20 hover:text-white/90",
			)}
		>
			<span
				aria-hidden="true"
				className={cn(
					"grid size-7 shrink-0 place-items-center rounded-lg border transition-colors duration-150",
					on
						? "border-brand/40 bg-brand/15 text-white"
						: "border-white/10 bg-white/[0.04] text-white/55",
				)}
			>
				<PluginIcon id={id} className="size-3.5" />
			</span>
			<span className="flex flex-col lg:flex-1">
				{label}
				{description ? (
					<span
						id={descriptionId}
						className="text-xs font-normal text-white/55"
					>
						{description}
					</span>
				) : null}
			</span>
			<span
				aria-hidden="true"
				className={cn(
					"relative ml-1 hidden h-5 w-9 shrink-0 rounded-full border transition-colors duration-150 sm:block",
					on
						? "border-brand/60 bg-brand/25"
						: "border-white/15 bg-white/[0.05]",
				)}
			>
				<span
					className={cn(
						"absolute top-1/2 left-0.5 size-3.5 -translate-y-1/2 rounded-full transition-[translate,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
						on
							? "translate-x-4 bg-white shadow-[0_0_8px_rgb(255_88_0/0.7)]"
							: "bg-white/45",
					)}
				/>
			</span>
		</button>
	);
}

export function PluginsShowcase({ playground }: { playground: Playground }) {
	const rootRef = useRef<HTMLDivElement>(null);
	const { active, reduced } = usePlayback(rootRef);
	const near = useNear(rootRef, "600px");
	const [enabled, setEnabled] = useState<ReadonlySet<PluginId>>(
		() => new Set(DEFAULT_PLUGINS),
	);
	const [flash, setFlash] = useState<ReadonlySet<string>>(() => new Set());
	const [hub, setHub] = useState<HubState>("poster");
	const [Rive, setRive] = useState<typeof PluginsRive>();
	const [demo, setDemo] = useState(true);
	const demoStep = useRef(0);
	const [interacting, setInteracting] = useState(false);
	const interactTimer = useRef<number>(undefined);

	useEffect(() => {
		if (reduced) {
			if (hub === "loading" || hub === "live") setHub("poster");
			return;
		}
		if (!near || hub !== "poster") return;
		setHub("loading");
		import("./plugins-rive").then(
			(module) => setRive(() => module.default),
			() => setHub("failed"),
		);
	}, [reduced, near, hub]);

	const lines = useMemo(() => sourceLines(enabled), [enabled]);

	function apply(next: ReadonlySet<PluginId>) {
		const before = new Set(lines.map((line) => line.key));
		const added = new Set(
			sourceLines(next)
				.filter((line) => !before.has(line.key))
				.map((line) => line.key),
		);
		for (const id of next) if (!enabled.has(id)) added.add(`name-${id}`);
		setEnabled(next);
		setFlash(added);
	}

	function toggle(id: PluginId) {
		setDemo(false);
		setInteracting(true);
		window.clearTimeout(interactTimer.current);
		interactTimer.current = window.setTimeout(
			() => setInteracting(false),
			INTERACT_MS,
		);
		const next = new Set(enabled);
		if (!next.delete(id)) next.add(id);
		apply(next);
	}

	useEffect(() => () => window.clearTimeout(interactTimer.current), []);

	useEffect(() => {
		if (flash.size === 0) return;
		const timer = window.setTimeout(() => setFlash(new Set()), FLASH_MS);
		return () => window.clearTimeout(timer);
	}, [flash]);

	const demoRunning =
		demo && active && !reduced && (hub === "live" || hub === "failed");
	const applyRef = useRef(apply);
	applyRef.current = apply;
	useEffect(() => {
		if (!demoRunning) return;
		const timer = window.setInterval(() => {
			demoStep.current = (demoStep.current + 1) % DEMO_STATES.length;
			applyRef.current(new Set(DEMO_STATES[demoStep.current]));
		}, DEMO_STEP_MS);
		return () => window.clearInterval(timer);
	}, [demoRunning]);

	const live = hub === "live" && !reduced;
	const pg = playground.pluginImport;

	return (
		<MotionConfig reducedMotion="user">
			<div
				ref={rootRef}
				onPointerDown={() => setDemo(false)}
				onKeyDown={() => setDemo(false)}
				className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#18181c] shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_40px_100px_-48px_rgb(0_0_0/0.9)]"
			>
				<div className="grid lg:grid-cols-[minmax(0,1fr)_19rem]">
					<div className="relative overflow-hidden px-4 pt-8 pb-6 sm:px-10 sm:pt-10 lg:py-4">
						<div
							aria-hidden="true"
							className="absolute inset-0 bg-[radial-gradient(rgb(255_255_255/0.08)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_72%)]"
						/>
						<div
							aria-hidden="true"
							className="absolute top-1/2 left-1/2 aspect-square w-[min(80%,460px)] -translate-1/2 rounded-full bg-[radial-gradient(closest-side,rgb(255_88_0/0.14),transparent)]"
						/>
						<div className="relative mx-auto aspect-[640/420] w-full max-w-[600px] [container-type:inline-size] lg:max-w-[520px]">
							<PluginsPoster
								enabled={enabled}
								className={cn(
									"absolute inset-0 size-full transition-opacity duration-300 motion-reduce:transition-none",
									live ? "opacity-0" : "opacity-100",
								)}
							/>
							{Rive && !reduced && (hub === "loading" || hub === "live") ? (
								<div
									className={cn(
										"absolute inset-0 transition-opacity duration-300",
										live ? "opacity-100" : "opacity-0",
									)}
								>
									<Rive
										enabled={enabled}
										playing={(active || interacting) && !reduced}
										onReady={() => setHub("live")}
										onError={() => setHub("failed")}
									/>
								</div>
							) : null}
							<HubLabels enabled={enabled} reduced={reduced} />
						</div>
					</div>

					<div
						role="group"
						aria-label="Plugins"
						className="relative flex flex-wrap justify-center gap-2 border-t border-white/[0.06] p-4 lg:flex-col lg:flex-nowrap lg:justify-center lg:border-t-0 lg:border-l lg:p-5"
					>
						{PLUGINS.map((plugin) => (
							<Toggle
								key={plugin.id}
								id={plugin.id}
								label={plugin.label}
								description={plugin.description}
								on={enabled.has(plugin.id)}
								onToggle={() => toggle(plugin.id)}
							/>
						))}
					</div>
				</div>

				<div
					role="region"
					aria-label="Plugin configuration example"
					className="relative border-t border-white/[0.06] bg-[#141417] text-[#e1e4e8]"
				>
					<div className="flex h-10 items-center border-b border-white/[0.06] px-4 lg:pointer-events-none lg:absolute lg:top-3 lg:right-4 lg:z-10 lg:h-auto lg:border-b-0 lg:p-0">
						<span className="rounded-md border border-white/10 bg-[#141417] px-2 py-0.5 font-mono text-xs text-white/70">
							billing.ts
						</span>
					</div>
					<div
						tabIndex={0}
						aria-label="billing.ts"
						className="overflow-x-auto overscroll-x-contain py-3 font-mono text-[0.8125rem] leading-[1.6] outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset"
						style={{
							height: `calc(${MAX_CODE_LINES} * 1.6 * 0.8125rem + 1.5rem)`,
						}}
					>
						<pre className="m-0 min-w-max [tab-size:2]">
							<code className="grid">
								<AnimatePresence initial={false} mode="popLayout">
									{lines.map((line, index) => (
										<motion.div
											key={line.key}
											layout="position"
											initial={reduced ? false : { opacity: 0, x: -8 }}
											animate={{ opacity: 1, x: 0 }}
											exit={{
												opacity: 0,
												transition: { duration: reduced ? 0 : 0.12 },
											}}
											transition={LINE_SPRING}
											className={cn(
												"flex border-l-2 pr-6 transition-colors duration-500",
												flash.has(line.key)
													? "border-brand bg-brand/10"
													: "border-transparent",
											)}
										>
											<span
												aria-hidden="true"
												className="inline-block w-11 shrink-0 pr-5 text-right text-white/50 tabular-nums select-none"
											>
												{index + 1}
											</span>
											<span>
												{line.names ? (
													<>
														<Tokens line={pg.prefix} />
														{line.names.map((entry, i) => (
															<span key={entry.id}>
																{i > 0 ? (
																	<span style={{ color: pg.separator.color }}>
																		{pg.separator.content}
																	</span>
																) : null}
																<span
																	style={{ color: pg.nameColor }}
																	className={cn(
																		"rounded-sm transition-colors duration-500",
																		flash.has(`name-${entry.id}`)
																			? "bg-brand/25"
																			: "bg-transparent",
																	)}
																>
																	{entry.name}
																</span>
															</span>
														))}
														<Tokens line={pg.suffix} />
													</>
												) : (
													<Tokens
														line={
															playground.lines[line.text] ?? [
																{ content: line.text },
															]
														}
													/>
												)}
											</span>
										</motion.div>
									))}
								</AnimatePresence>
							</code>
						</pre>
					</div>
				</div>
			</div>
		</MotionConfig>
	);
}
