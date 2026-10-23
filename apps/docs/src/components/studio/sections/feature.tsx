import type { ReactNode } from "react";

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
} & (
	| {
			shots: FeatureShots;
			media?: never;
	  }
	| {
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
}: FeatureSectionProps) {
	return (
		<Section
			id={id}
			wide
			label={label}
			title={title}
			lede={lede}
			compose={(header) => (
				<>
					<div className="flex flex-col items-center gap-6">
						{header}
						<ul className="flex w-fit max-w-full flex-col gap-2.5 text-sm text-fd-muted-foreground md:text-base">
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
							<ArrowLink href={link.href} className="-my-1">
								{link.label}
							</ArrowLink>
						) : null}
					</div>
					<div className="w-full min-w-0">
						{shots === undefined ? media : <ShotStack shots={shots} />}
					</div>
				</>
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
