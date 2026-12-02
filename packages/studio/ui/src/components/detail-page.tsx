import { Card } from "@senly/ui/react/card";
import { CopyButton } from "@senly/ui/react/copy-button";
import { Skeleton } from "@senly/ui/react/skeleton";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@senly/ui/react/tooltip";
import { createLink } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { forwardRef, useEffect, useLayoutEffect, useRef } from "react";
import type {
	AnchorHTMLAttributes,
	ReactElement,
	ReactNode,
	RefObject,
} from "react";

import type { DomainErrorCode } from "../../../src/lanes/domain/contract";
import { detailDocumentTitle } from "../lib/detail-copy";
import { DomainLaneError } from "../lib/domain-client";
import { JobsLaneError } from "../lib/jobs-client";
import { useBackToList } from "../routes/customers/back-to-list";
import { DomainErrorPanel, isRecordNotFound } from "../routes/customers/errors";
import { FieldGrid } from "./detail-fields";
import { TestClockBadge } from "./test-clock-badge";
import type { TestClockRef } from "./test-clock-badge";
import { TimeCell } from "./time-cell";

import "../routes/domain.css";

export const useDocumentTitle = (
	label: string | null,
	section: string,
	notFound = false,
): void => {
	useEffect(() => {
		if (label === null && !notFound) return;
		document.title = detailDocumentTitle({
			label: label ?? "",
			section,
			notFound,
		});
	}, [label, section, notFound]);
};

const BackAnchor = forwardRef<
	HTMLAnchorElement,
	AnchorHTMLAttributes<HTMLAnchorElement>
>(function BackAnchor({ onClick, children, ...props }, ref) {
	const backToList = useBackToList();
	return (
		<a
			ref={ref}
			{...props}
			className="domain-detail__back"
			onClick={(event) => {
				backToList(event);
				onClick?.(event);
			}}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			{children}
		</a>
	);
});

export const DetailBackLink = createLink(BackAnchor);

export const DetailStamp = ({
	children,
	title,
}: {
	children: ReactNode;
	title?: string | undefined;
}): ReactElement => (
	<span className="domain-detail__stamp" title={title}>
		{children}
	</span>
);

export const CreatedStamp = ({ iso }: { iso: string }): ReactElement => (
	<DetailStamp>
		<TimeCell iso={iso} format="date" prefix="Created" />
	</DetailStamp>
);

const IdChip = ({
	id,
	subject,
}: {
	id: string;
	subject: string;
}): ReactElement => (
	<Tooltip>
		<TooltipTrigger render={<span className="domain-chip-group" />}>
			<CopyButton
				value={id}
				subject={subject}
				variant="secondary"
				iconPlacement="end"
				className="domain-idchip"
				aria-label={`Copy ${subject} ${id}`}
			>
				<code className="domain-idchip__value" translate="no">
					{id}
				</code>
			</CopyButton>
		</TooltipTrigger>
		<TooltipContent>
			<span translate="no">{id}</span>
		</TooltipContent>
	</Tooltip>
);

export type DetailHeaderProps = {
	back: ReactNode;
	title: ReactNode;
	recordType?: string | undefined;
	kind?: "name" | "money";
	titleHint?: string | undefined;
	status?: ReactNode;
	actions?: ReactNode;
	meta?: ReadonlyArray<ReactNode>;
	createdAt?: string | null | undefined;
	updatedAt?: string | null | undefined;
	testClock?: TestClockRef | null | undefined;
	id: string;
	idSubject: string;
	headingRef: RefObject<HTMLHeadingElement | null>;
};

export const DetailHeader = ({
	back,
	title,
	recordType,
	kind = "name",
	titleHint,
	status,
	actions,
	meta = [],
	createdAt,
	updatedAt,
	testClock,
	id,
	idSubject,
	headingRef,
}: DetailHeaderProps): ReactElement => {
	useEffect(() => {
		if (document.activeElement?.id !== "main") return;
		headingRef.current?.focus({ preventScroll: true });
	}, [headingRef, id]);
	return (
		<div className="domain-detail__header">
			{back}
			<div className="domain-detail__heading">
				{recordType === undefined ? null : (
					<span className="domain-detail__type">{recordType}</span>
				)}
				<div className="domain-detail__head">
					<div className="domain-detail__title-row">
						<h1
							ref={headingRef}
							tabIndex={-1}
							data-landing=""
							className={
								kind === "money"
									? "domain-detail__title domain-detail__title--money"
									: "domain-detail__title"
							}
							title={titleHint}
						>
							{title}
						</h1>
						{status}
					</div>
					{actions}
				</div>
				<div className="domain-detail__meta">
					{meta.filter(
						(item) => item !== null && item !== undefined && item !== false,
					)}
					{createdAt === null || createdAt === undefined ? null : (
						<CreatedStamp iso={createdAt} />
					)}
					{updatedAt === null ||
					updatedAt === undefined ||
					updatedAt === createdAt ? null : (
						<DetailStamp>
							<TimeCell iso={updatedAt} prefix="Updated" />
						</DetailStamp>
					)}
					{testClock === null || testClock === undefined ? null : (
						<TestClockBadge {...testClock} />
					)}
					<IdChip id={id} subject={idSubject} />
				</div>
			</div>
		</div>
	);
};

const useStickyWhenFits = (): RefObject<HTMLDivElement | null> => {
	const asideRef = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const aside = asideRef.current;
		if (aside === null) return;
		const scroller = aside.closest("main");
		if (scroller === null) return;
		const update = (): void => {
			const frame = getComputedStyle(scroller);
			const inset =
				Number.parseFloat(getComputedStyle(aside).top) * 2 +
				Number.parseFloat(frame.paddingTop) +
				Number.parseFloat(frame.paddingBottom);
			aside.toggleAttribute(
				"data-sticky",
				aside.offsetHeight + inset <= scroller.clientHeight,
			);
		};
		const observer = new ResizeObserver(update);
		observer.observe(aside);
		observer.observe(scroller);
		return () => observer.disconnect();
	}, []);
	return asideRef;
};

const DetailColumns = ({
	main,
	aside,
}: {
	main: ReactNode;
	aside: ReactNode;
}): ReactElement => {
	const asideRef = useStickyWhenFits();
	return (
		<div className="domain-detail__body">
			<div className="domain-detail__aside" ref={asideRef}>
				{aside}
			</div>
			<div className="domain-detail__main">{main}</div>
		</div>
	);
};

export const DetailPage = ({
	title,
	section,
	header,
	attention,
	main,
	aside,
}: {
	title: string;
	section: string;
	header: ReactNode;
	attention?: ReactNode;
	main: ReactNode;
	aside: ReactNode;
}): ReactElement => {
	useDocumentTitle(title, section);
	return (
		<div className="domain-detail">
			{header}
			{attention === undefined ? null : (
				<div className="domain-detail__attention">{attention}</div>
			)}
			<DetailColumns main={main} aside={aside} />
		</div>
	);
};

export type SkeletonCard =
	| { kind: "fields"; title: string; count: number }
	| { kind: "table"; title: string; rows: number }
	| { kind: "json"; title: string };

const SkeletonCards = ({
	cards,
}: {
	cards: ReadonlyArray<SkeletonCard>;
}): ReactElement => (
	<>
		{cards.map((card) => (
			<Card className="domain-card" key={card.title} aria-hidden="true">
				<h2 className="domain-card__title">{card.title}</h2>
				{card.kind === "fields" ? (
					<FieldGrid>
						{Array.from({ length: card.count }, (_, slot) => (
							<div className="domain-field" key={`field-${String(slot)}`}>
								<Skeleton className="domain-line domain-line--label" />
								<Skeleton className="domain-line domain-line--email" />
							</div>
						))}
					</FieldGrid>
				) : card.kind === "table" ? (
					<div className="domain-skeleton-rows">
						{Array.from({ length: card.rows }, (_, slot) => (
							<Skeleton
								key={`row-${String(slot)}`}
								className="domain-line domain-line--row"
							/>
						))}
					</div>
				) : (
					<Skeleton className="domain-line domain-line--block" />
				)}
			</Card>
		))}
	</>
);

export type SkeletonLayout = {
	main: ReadonlyArray<SkeletonCard>;
	aside: ReadonlyArray<SkeletonCard>;
};

export const DetailSkeleton = ({
	back,
	cards,
}: {
	back: ReactNode;
	cards: SkeletonLayout;
}): ReactElement => (
	<div className="domain-detail" aria-busy="true">
		<div className="domain-detail__header">
			{back}
			<div className="domain-detail__heading" aria-hidden="true">
				<div className="domain-detail__head">
					<Skeleton className="domain-line domain-line--title" />
				</div>
				<div className="domain-detail__meta">
					<Skeleton className="domain-line domain-line--id" />
				</div>
			</div>
		</div>
		<DetailColumns
			main={<SkeletonCards cards={cards.main} />}
			aside={<SkeletonCards cards={cards.aside} />}
		/>
	</div>
);

export type NotFoundCode = Extract<DomainErrorCode, `unknown_${string}`>;

export const DetailError = ({
	back,
	section,
	error,
	notFound,
	onRetry,
}: {
	back: ReactNode;
	section: string;
	error: Error;
	notFound?: NotFoundCode;
	onRetry: () => void;
}): ReactElement => {
	const rootRef = useRef<HTMLDivElement>(null);
	const shown =
		notFound !== undefined &&
		error instanceof DomainLaneError &&
		error.code === "invalid_input"
			? new DomainLaneError(notFound, error.message, 404)
			: error;
	const missing =
		isRecordNotFound(shown) ||
		(shown instanceof JobsLaneError &&
			(shown.code === "unknown_job" || shown.code === "unknown_queue"));
	useDocumentTitle(null, section, missing);
	useEffect(() => {
		if (document.activeElement?.id !== "main") return;
		rootRef.current
			?.querySelector<HTMLElement>("[data-landing]")
			?.focus({ preventScroll: true });
	}, [error]);
	return (
		<div className="domain-detail" ref={rootRef}>
			<div className="domain-detail__header">{back}</div>
			<DomainErrorPanel
				error={shown}
				onRetry={missing ? undefined : onRetry}
				headingLevel={1}
				showBack={false}
			/>
		</div>
	);
};
