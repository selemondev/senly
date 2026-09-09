"use client";

import type { EmblaCarouselType, EmblaOptionsType } from "embla-carousel";
import type { UseEmblaCarouselType } from "embla-carousel-react";
import useEmblaCarousel from "embla-carousel-react";
import type { ComponentPropsWithoutRef } from "react";
import {
	createContext,
	forwardRef,
	useCallback,
	useContext,
	useEffect,
	useState,
} from "react";

import { cn } from "../lib/utils";

type EmblaApi = EmblaCarouselType | undefined;
type EmblaOptions = EmblaOptionsType;

type CarouselContextValue = {
	carouselRef: UseEmblaCarouselType[0];
	api: EmblaApi;
	scrollPrev: () => void;
	scrollNext: () => void;
	canScrollPrev: boolean;
	canScrollNext: boolean;
	orientation: "horizontal" | "vertical";
};

const CarouselContext = createContext<CarouselContextValue | null>(null);

function useCarousel() {
	const context = useContext(CarouselContext);
	if (!context) {
		throw new Error("useCarousel must be used within a <Carousel>");
	}
	return context;
}

function ChevronLeft() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="m10 4-4 4 4 4"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function ChevronRight() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="m6 4 4 4-4 4"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

type CarouselProps = ComponentPropsWithoutRef<"div"> & {
	orientation?: "horizontal" | "vertical";
	opts?: EmblaOptions;
	setApi?: (api: EmblaApi) => void;
};

const Carousel = forwardRef<HTMLDivElement, CarouselProps>(function Carousel(
	{ orientation = "horizontal", opts, setApi, className, children, ...props },
	ref,
) {
	const [carouselRef, api] = useEmblaCarousel({
		...opts,
		axis: orientation === "horizontal" ? "x" : "y",
	});
	const [canScrollPrev, setCanScrollPrev] = useState(false);
	const [canScrollNext, setCanScrollNext] = useState(false);

	const onSelect = useCallback((embla: EmblaApi) => {
		if (!embla) return;
		setCanScrollPrev(embla.canScrollPrev());
		setCanScrollNext(embla.canScrollNext());
	}, []);

	const scrollPrev = useCallback(() => api?.scrollPrev(), [api]);
	const scrollNext = useCallback(() => api?.scrollNext(), [api]);

	useEffect(() => {
		if (api && setApi) setApi(api);
	}, [api, setApi]);

	useEffect(() => {
		if (!api) return;
		onSelect(api);
		api.on("reInit", onSelect);
		api.on("select", onSelect);
		return () => {
			api.off("select", onSelect);
			api.off("reInit", onSelect);
		};
	}, [api, onSelect]);

	return (
		<CarouselContext.Provider
			value={{
				carouselRef,
				api,
				scrollPrev,
				scrollNext,
				canScrollPrev,
				canScrollNext,
				orientation,
			}}
		>
			<div
				ref={ref}
				role="region"
				aria-roledescription="carousel"
				data-slot="carousel"
				data-orientation={orientation}
				className={cn("senly-carousel", className)}
				{...props}
			>
				{children}
			</div>
		</CarouselContext.Provider>
	);
});

const CarouselContent = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<"div">
>(function CarouselContent({ className, ...props }, ref) {
	const { carouselRef, orientation } = useCarousel();
	return (
		<div
			ref={carouselRef}
			data-slot="carousel-content"
			className="senly-carousel__viewport"
		>
			<div
				ref={ref}
				className={cn(
					"senly-carousel__track",
					orientation === "vertical" && "senly-carousel__track--vertical",
					className,
				)}
				{...props}
			/>
		</div>
	);
});

const CarouselItem = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<"div">
>(function CarouselItem({ className, ...props }, ref) {
	return (
		<div
			ref={ref}
			role="group"
			aria-roledescription="slide"
			data-slot="carousel-item"
			className={cn("senly-carousel__item", className)}
			{...props}
		/>
	);
});

const CarouselPrevious = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<"button">
>(function CarouselPrevious({ className, ...props }, ref) {
	const { scrollPrev, canScrollPrev } = useCarousel();
	return (
		<button
			ref={ref}
			type="button"
			data-slot="carousel-previous"
			className={cn(
				"senly-carousel__button",
				"senly-carousel__button--prev",
				className,
			)}
			disabled={!canScrollPrev}
			onClick={scrollPrev}
			aria-label="Previous slide"
			{...props}
		>
			<ChevronLeft />
		</button>
	);
});

const CarouselNext = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<"button">
>(function CarouselNext({ className, ...props }, ref) {
	const { scrollNext, canScrollNext } = useCarousel();
	return (
		<button
			ref={ref}
			type="button"
			data-slot="carousel-next"
			className={cn(
				"senly-carousel__button",
				"senly-carousel__button--next",
				className,
			)}
			disabled={!canScrollNext}
			onClick={scrollNext}
			aria-label="Next slide"
			{...props}
		>
			<ChevronRight />
		</button>
	);
});

export type { CarouselProps };
export {
	Carousel,
	CarouselContent,
	CarouselItem,
	CarouselNext,
	CarouselPrevious,
	useCarousel,
};
