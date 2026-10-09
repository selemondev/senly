import type { ReactNode } from "react";

import { cn } from "@/components/landing/kit/cn";
import { Section } from "@/components/landing/kit/section";
import { StudioFrame } from "@/components/studio/frame";

export interface FeatureSectionProps {
	id: string;
	label: string;
	title: string;
	lede: string;
	/** Things to try in the demo, written as short imperatives. */
	tryItems: readonly string[];
	frameLabel: string;
	children: ReactNode;
	/** Puts the demo on the left from `lg` up. */
	reverse?: boolean;
}

export function FeatureSection({
	id,
	label,
	title,
	lede,
	tryItems,
	frameLabel,
	children,
	reverse,
}: FeatureSectionProps) {
	return (
		<Section
			id={id}
			wide
			label={label}
			title={title}
			lede={lede}
			compose={(header) => (
				<div
					className={cn(
						"grid gap-8 lg:items-center lg:gap-12",
						reverse
							? "lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]"
							: "lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]",
					)}
				>
					<div
						className={cn(
							"flex min-w-0 flex-col gap-6",
							reverse && "lg:order-2",
						)}
					>
						{header}
						<div className="flex flex-col gap-3">
							<p
								id={`${id}-try`}
								className="text-sm font-medium text-fd-foreground"
							>
								Try it in the demo
							</p>
							<ul
								aria-labelledby={`${id}-try`}
								className="flex flex-col gap-2 text-sm text-fd-muted-foreground md:text-base"
							>
								{tryItems.map((item) => (
									<li key={item} className="flex items-start gap-2.5">
										<span
											aria-hidden="true"
											className="mt-[0.5em] size-1.5 shrink-0 rounded-full bg-brand"
										/>
										{item}
									</li>
								))}
							</ul>
						</div>
					</div>
					{/* A light island: product UI stays in the light theme inside an inverse band. */}
					<div
						data-theme="light"
						className={cn(
							"min-w-0 text-fd-foreground",
							reverse && "lg:order-1",
						)}
					>
						<StudioFrame
							label={frameLabel}
							className="h-[26rem] shadow-[0_0_0_1px_rgb(0_0_0/0.03),0_2px_6px_-2px_rgb(0_0_0/0.08),0_24px_56px_-24px_rgb(0_0_0/0.28)] sm:h-[30rem]"
						>
							{children}
						</StudioFrame>
					</div>
				</div>
			)}
		/>
	);
}
