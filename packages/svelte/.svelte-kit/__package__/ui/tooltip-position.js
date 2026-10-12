/**
 * Recharts' Tooltip placement on one axis: `offset` past the anchor, flipped to the other side
 * when the tooltip would overflow `limit`, and never pushed below 0.
 */
export function tooltipPosition(anchor, size, limit, offset) {
    const after = anchor + offset;
    if (after + size <= limit)
        return after;
    return Math.max(anchor - size - offset, 0);
}
