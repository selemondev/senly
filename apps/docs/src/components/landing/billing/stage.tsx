"use client";

import {
	useEffect,
	useId,
	useRef,
	useState,
	type ComponentType,
	type FocusEvent,
} from "react";

import { cn } from "@/components/landing/kit/cn";
import { FrameDots } from "@/components/landing/kit/frame";
import { usePlayback } from "@/components/landing/kit/use-playback";

import { AgentsScene } from "./scenes/agents";
import { OneTimeScene } from "./scenes/one-time";
import { SeatsScene } from "./scenes/seats";
import { SubscriptionsScene } from "./scenes/subscriptions";
import { UsageScene } from "./scenes/usage";
import { Switcher, tabId } from "./switcher";

const ROW_MS = 7000;

const SCENES = {
	"one-time": OneTimeScene,
	subscriptions: SubscriptionsScene,
	usage: UsageScene,
	seats: SeatsScene,
	agents: AgentsScene,
} satisfies Record<string, ComponentType<{ active: boolean }>>;

export interface BillingModel {
	id: keyof typeof SCENES;
	label: string;
	file: string;
	summary: string;
	html: string;
}

export function BillingStage({ models }: { models: readonly BillingModel[] }) {
	const baseId = useId();
	const panelId = `${baseId}-panel`;
	const rootRef = useRef<HTMLDivElement>(null);
	const progressRef = useRef<HTMLSpanElement>(null);
	const codeRef = useRef<HTMLDivElement>(null);
	const elapsed = useRef(0);
	const [index, setIndex] = useState(0);
	const [stopped, setStopped] = useState(false);
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const [moreBelow, setMoreBelow] = useState(false);
	const { active, reduced } = usePlayback(rootRef);
	const autoplay = !stopped && !reduced;
	const playing = autoplay && active && !hovered && !focused;
	const current = models[index] ?? models[0]!;

	useEffect(() => {
		elapsed.current = 0;
		if (progressRef.current) progressRef.current.style.transform = "scaleX(0)";
	}, [index]);

	useEffect(() => {
		if (!playing) return;
		let frame = 0;
		let last: number | undefined;
		const tick = (now: number) => {
			elapsed.current += last === undefined ? 0 : Math.max(0, now - last);
			last = now;
			const progress = Math.min(elapsed.current / ROW_MS, 1);
			if (progressRef.current)
				progressRef.current.style.transform = `scaleX(${progress})`;
			if (progress >= 1) {
				elapsed.current = 0;
				setIndex((value) => (value + 1) % models.length);
			}
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [playing, models.length]);

	function select(next: number) {
		setStopped(true);
		setIndex(next);
	}

	function updateFade() {
		const code = codeRef.current;
		if (!code) return;
		setMoreBelow(code.scrollTop + code.clientHeight < code.scrollHeight - 1);
	}

	useEffect(() => {
		const code = codeRef.current;
		if (!code) return;
		code.scrollTop = 0;
		updateFade();
		const observer = new ResizeObserver(updateFade);
		observer.observe(code);
		return () => observer.disconnect();
	}, [index]);

	function onBlur(event: FocusEvent<HTMLDivElement>) {
		if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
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
				id={panelId}
				role="tabpanel"
				aria-labelledby={tabId(baseId, current.id)}
				data-model={current.id}
				className="grid overflow-hidden rounded-2xl bg-fd-card shadow-[0_0_0_1px_rgb(19_19_22/8%),0_1px_2px_-1px_rgb(19_19_22/6%),0_12px_32px_-16px_rgb(19_19_22/14%)] lg:h-[620px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
			>
				<div className="code-window flex min-h-0 min-w-0 flex-col bg-[#16161a] text-[#e1e4e8]">
					<div className="flex min-h-11 items-center gap-3 border-b border-white/10 px-4 text-white/60">
						<FrameDots />
						<span className="grid min-w-0 font-mono text-xs">
							{models.map((model) => (
								<span
									key={model.id}
									aria-hidden={model.id === current.id ? undefined : true}
									className={cn(
										"[grid-area:1/1] truncate transition-opacity duration-200 motion-reduce:transition-none",
										model.id === current.id ? "opacity-100" : "opacity-0",
									)}
								>
									{model.file}
								</span>
							))}
						</span>
					</div>
					<div className="relative flex min-h-0 flex-1 flex-col">
						<div
							ref={codeRef}
							role="region"
							aria-label={`${current.file} source`}
							tabIndex={0}
							onScroll={updateFade}
							className="max-h-[28rem] min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset lg:max-h-none"
						>
							<div className="relative">
								{models.map((model) => {
									const open = model.id === current.id;
									return (
										<div
											key={model.id}
											aria-hidden={open ? undefined : true}
											inert={!open}
											data-active={open ? "" : undefined}
											className={cn(
												"code-window__file min-w-0",
												// Only the open file sets the scroll height; the others overlay it while they fade.
												open
													? "relative"
													: "absolute inset-x-0 top-0 h-full overflow-hidden",
											)}
											dangerouslySetInnerHTML={{ __html: model.html }}
										/>
									);
								})}
							</div>
						</div>
						<div
							aria-hidden="true"
							className={cn(
								"pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-[#16161a] to-transparent transition-opacity duration-200 motion-reduce:transition-none",
								moreBelow ? "opacity-100" : "opacity-0",
							)}
						/>
					</div>
				</div>

				<div className="flex min-h-0 min-w-0 flex-col gap-5 border-t border-fd-border bg-fd-muted/40 p-5 sm:p-6 lg:overflow-y-auto lg:border-t-0 lg:border-l">
					<p className="grid text-[13px] text-pretty text-fd-muted-foreground">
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
					<div className="grid min-h-0 flex-1 items-start lg:items-center">
						{models.map((model) => {
							const Scene = SCENES[model.id];
							const open = model.id === current.id;
							return (
								<div
									key={model.id}
									aria-hidden={open ? undefined : true}
									inert={!open}
									data-model-scene={model.id}
									data-active={open ? "" : undefined}
									className="billing-stage__scene [grid-area:1/1] flex min-w-0 justify-center"
								>
									<Scene active={open && active} />
								</div>
							);
						})}
					</div>
				</div>
			</div>
		</div>
	);
}
