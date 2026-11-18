import type { ReactNode } from "react";

import { cn } from "@/components/landing/kit/cn";
import { Section } from "@/components/landing/kit/section";
import type { Shot } from "@/components/studio/shots";
import {
	ArrowLink,
	ShotImage,
	type ShotCrop,
	StudioWindow,
} from "@/components/studio/window";

export interface FeatureShot {
	shot: Shot;
	title: string;
	crop: ShotCrop;
}

export type FeatureSectionProps = {
	id: string;
	label: string;
	title: string;
	lede: string;
	points: readonly string[];
	link?: { label: string; href: string };
	reverse?: boolean;
} & (
	| {
			shot: FeatureShot;
			media?: never;
	  }
	| {
			media: ReactNode;
			shot?: never;
	  }
);

export function FeatureSection({
	id,
	label,
	title,
	lede,
	points,
	shot,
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
			align="left"
			compose={(header) => (
				<div
					className={cn(
						"grid gap-10 lg:items-center lg:gap-14",
						reverse
							? "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
							: "lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
					)}
				>
					<div
						className={cn(
							"flex min-w-0 flex-col gap-6 lg:[&_h2]:text-4xl lg:[&_h2]:leading-[1.05] xl:[&_h2]:text-5xl",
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
						{shot === undefined ? (
							media
						) : (
							<StudioWindow title={shot.title}>
								<ShotImage shot={shot.shot} crop={shot.crop} />
							</StudioWindow>
						)}
					</div>
				</div>
			)}
		/>
	);
}
