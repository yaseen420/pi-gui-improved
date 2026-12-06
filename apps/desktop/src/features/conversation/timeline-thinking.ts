import type { TranscriptMessage } from "../../../contracts/timeline-types";

/**
 * The transcript the timeline draws, with reasoning rows removed when "Show thinking" is off.
 * Main keeps every row in its cache, so switching the setting on again restores them without a
 * reload, and the rows around a removed one never move.
 */
export function withoutThinking(
  transcript: readonly TranscriptMessage[] | undefined,
  view: { readonly showThinking?: boolean } | null,
): readonly TranscriptMessage[] {
  const rows = transcript ?? [];
  return view?.showThinking === false ? rows.filter((item) => item.kind !== "thinking") : rows;
}
