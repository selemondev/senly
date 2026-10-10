import type { ReactNode } from "react";

import { cn } from "@/components/landing/kit/cn";
import { Section } from "@/components/landing/kit/section";
import type { Shot } from "@/components/studio/shots";
import { ArrowLink, ShotImage, StudioWindow } from "@/components/studio/window";

export interface FeatureShot {
	shot: Shot;
	title: string;
}

type FeatureShots =
	| readonly [FeatureShot]
	| readonly [FeatureShot, FeatureShot];

export type FeatureSectionProps = {
	id: string;
	label: string;
	title: string;
	lede: string;
	points: readonly string[];
	link?: { label: string; href: string };
	/** Puts the screenshots on the left from `lg` up. */
	reverse?: boolean;
} & (
	| {
			/** One screenshot, or two shown as a stack with the second in front. */
			shots: FeatureShots;
			media?: never;
	  }
	| {
			/** Shown in place of the screenshots, such as a live demo. */
			media: ReactNode;
			shots?: never;
	  }
);

export function FeatureSection({
	id,
	label,
	title,
	lede,
	points,
	shots,
	media,
	link,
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
						"grid gap-10 lg:items-center lg:gap-14",
						reverse
							? "lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]"
							: "lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]",
					)}
				>
					{/* The shared header is 48px from lg, which breaks titles into 4-5 lines in this column below xl. */}
					<div
						className={cn(
							"flex min-w-0 flex-col gap-6 lg:[&_h2]:text-4xl xl:[&_h2]:text-5xl",
							reverse && "lg:order-2",
						)}
					>
						{header}
						<ul className="flex flex-col gap-2.5 text-sm text-fd-muted-foreground md:text-base">
							{points.map((point) => (
								<li key={point} className="flex items-start gap-2.5">
									<span
										aria-hidden="true"
										className="mt-[calc(0.5lh-0.1875rem)] size-1.5 shrink-0 rounded-full bg-brand"
									/>
									<span className="text-pretty">{point}</span>
								</li>
							))}
						</ul>
						{link ? (
							<ArrowLink href={link.href} className="-my-1 self-start">
								{link.label}
							</ArrowLink>
						) : null}
					</div>
					<div className={cn("min-w-0", reverse && "lg:order-1")}>
						{shots === undefined ? media : <ShotStack shots={shots} />}
					</div>
				</div>
			)}
		/>
	);
}

function ShotStack({ shots }: { shots: FeatureShots }) {
	const [back, front] = shots;
	return front ? (
		<div className="grid">
			<StudioWindow
				title={back.title}
				className="col-start-1 row-start-1 mr-[12%] mb-[22%] self-start"
			>
				<ShotImage shot={back.shot} />
			</StudioWindow>
			<StudioWindow
				title={front.title}
				className="col-start-1 row-start-1 mt-[22%] ml-[12%] self-start"
			>
				<ShotImage shot={front.shot} />
			</StudioWindow>
		</div>
	) : (
		<StudioWindow title={back.title}>
			<ShotImage shot={back.shot} />
		</StudioWindow>
	);
}
