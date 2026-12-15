import { describe, expect, it } from "vitest";
import {
  DEFAULT_COLUMN_ORDER,
  clampColumnWidth,
  isColumnAutoHidden,
  normalizeColumnOrder,
  normalizeColumnWidths,
  normalizePinnedColumns,
  reorderColumns,
} from "./tableColumns.js";

describe("tableColumns", () => {
  it("clamps widths to each column's bounds", () => {
    expect(clampColumnWidth("title", 100)).toBe(280);
    expect(clampColumnWidth("title", 520.4)).toBe(520);
    expect(clampColumnWidth("title", 5000)).toBe(1400);
    expect(clampColumnWidth("unknown", 200)).toBeNull();
    expect(clampColumnWidth("score", "abc")).toBeNull();
  });

  it("normalizes column order by deduplicating and appending missing defaults", () => {
    const normalized = normalizeColumnOrder(["links", "title", "links", "nonexistent"]);
    expect(normalized.slice(0, 3)).toEqual(["links", "title", "score"]);
    expect(normalized).toHaveLength(DEFAULT_COLUMN_ORDER.length);
  });

  it("reorders columns cleanly without mutating the input", () => {
    const base = [...DEFAULT_COLUMN_ORDER];
    const next = reorderColumns(base, "dealer", "score");
    expect(next[0]).toBe("dealer");
    expect(next[1]).toBe("score");
    expect(base[0]).toBe("score");
  });

  it("auto-hides secondary columns on iPad portrait and landscape unless pinned", () => {
    // iPad Air 11" portrait (820px) hides last_reply, views, posted, age, expires, tags, votes
    expect(isColumnAutoHidden("last_reply", 820, [])).toBe(true);
    expect(isColumnAutoHidden("views", 820, [])).toBe(true);
    expect(isColumnAutoHidden("title", 820, [])).toBe(false);
    expect(isColumnAutoHidden("dealer", 820, [])).toBe(false);
    // Explicitly pinning overrides responsive auto-hide
    expect(isColumnAutoHidden("views", 820, ["views"])).toBe(false);

    // iPad Air 11" landscape (1180px) shows last_reply, hides views/posted/age/expires/tags/votes
    expect(isColumnAutoHidden("last_reply", 1180, [])).toBe(false);
    expect(isColumnAutoHidden("views", 1180, [])).toBe(true);
    expect(isColumnAutoHidden("posted", 1180, [])).toBe(true);

    // Wide desktop (1680px) shows everything
    expect(isColumnAutoHidden("votes", 1680, [])).toBe(false);
  });

  it("normalizes widths and pinned columns", () => {
    expect(normalizeColumnWidths({ title: 500, score: 20, bad: 100 })).toEqual({ title: 500, score: 46 });
    expect(normalizePinnedColumns(["views", "title", "views", "posted"])).toEqual(["views", "posted"]);
  });
});
