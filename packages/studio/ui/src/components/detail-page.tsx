import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { createLink, useLocation } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { forwardRef, useEffect, useRef } from "react";
import type {
	AnchorHTMLAttributes,
	ReactElement,
	ReactNode,
	RefObject,
} from "react";

import { detailDocumentTitle } from "../lib/detail-copy";
import { useBackToList } from "../routes/customers/back-to-list";
import { IdChip } from "../routes/customers/copy";
import { DomainErrorPanel, isRecordNotFound } from "../routes/customers/errors";
import { FieldGrid } from "./detail-fields";
import { TimeCell } from "./time-cell";

import "../routes/domain.css";

/**
 * Names the tab after the record. The shell sets its path title in a layout
 * effect, which runs before this passive one, so this one wins; `pathname`
 * re-runs it after the shell's on every route change.
 */
export const useDocumentTitle = (
	label: string | null,
	section: string,
	notFound = false,
): void => {
	const { pathname } = useLocation();
	useEffect(() => {
		if (label === null && !notFound) return;
		document.title = detailDocumentTitle({
			label: label ?? "",
			section,
			notFound,
		});
	}, [label, section, notFound, pathname]);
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
				// Walks history back to the exact filtered list the reader came
				// from; the router's own handler then sees the prevented default.
				backToList(event);
				onClick?.(event);
			}}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			{children}
		</a>
	);
});

/** A detail page's way back to its list, keeping the list's filters. */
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

/** The one creation stamp every header carries. */
export const CreatedStamp = ({ iso }: { iso: string }): ReactElement => (
	<DetailStamp>
		<TimeCell iso={iso} format="date" prefix="Created" />
	</DetailStamp>
);

export type DetailHeaderProps = {
	back: ReactNode;
	title: ReactNode;
	/** `money` sets tabular figures on the headline. */
	kind?: "name" | "money";
	/** The h1's title: a full URL behind a host. */
	titleHint?: string | undefined;
	status?: ReactNode;
	/** A `<DetailActions>`. */
	actions?: ReactNode;
	/** Row-2 items before the id chip, each element with its own `key`; null items are skipped. */
	meta?: ReadonlyArray<ReactNode>;
	id: string;
	/** The chip's accessible name: "Copy invoice id". */
	idLabel: string;
	/** The page owns it so its write dialogs can land focus on the h1. */
	headingRef: RefObject<HTMLHeadingElement | null>;
};

/**
 * The one detail header: h1, status and actions on row 1; meta and the id on
 * row 2. Both rows have a minimum height, so the h1 and the first card sit at
 * the same y on every page.
 */
export const DetailHeader = ({
	back,
	title,
	kind = "name",
	titleHint,
	status,
	actions,
	meta = [],
	id,
	idLabel,
	headingRef,
}: DetailHeaderProps): ReactElement => {
	useEffect(() => {
		// The route change focused `<main>` while the record was still loading;
		// hand the landing on to the heading now it exists.
		if (document.activeElement?.id !== "main") return;
		headingRef.current?.focus({ preventScroll: true });
	}, [headingRef, id]);
	return (
		<div className="domain-detail__header">
			{back}
			<div className="domain-detail__heading">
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
					<IdChip id={id} label={idLabel} />
				</div>
			</div>
		</div>
	);
};

/** The loaded page's frame; names the tab after the record. */
export const DetailPage = ({
	title,
	section,
	children,
}: {
	title: string;
	section: string;
	children: ReactNode;
}): ReactElement => {
	useDocumentTitle(title, section);
	return <div className="domain-detail">{children}</div>;
};

export type SkeletonCard =
	| { kind: "fields"; title: string; count: number }
	| { kind: "table"; title: string; rows: number }
	| { kind: "json"; title: string };

/** The loading frame mirrors the loaded one, so nothing jumps when the read lands. */
export const DetailSkeleton = ({
	back,
	cards,
}: {
	back: ReactNode;
	cards: ReadonlyArray<SkeletonCard>;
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
	</div>
);

/** A failed detail read: the back link, then the error as the page's h1. */
export const DetailError = ({
	back,
	section,
	error,
	onRetry,
}: {
	back: ReactNode;
	section: string;
	error: Error;
	onRetry: () => void;
}): ReactElement => {
	const rootRef = useRef<HTMLDivElement>(null);
	useDocumentTitle(null, section, isRecordNotFound(error));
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
				error={error}
				onRetry={onRetry}
				headingLevel={1}
				showBack={false}
			/>
		</div>
	);
};
