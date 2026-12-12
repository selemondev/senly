"use client";

import { lazy } from "react";

import { DeferOnView } from "./defer-on-view";

const LazyHeroStage = lazy(() =>
	import("../ui-page/hero-stage").then((module) => ({
		default: module.HeroStage,
	})),
);

export function DeferredHeroStage() {
	return (
		<DeferOnView minHeightClass="min-h-[38rem]">
			<LazyHeroStage />
		</DeferOnView>
	);
}
