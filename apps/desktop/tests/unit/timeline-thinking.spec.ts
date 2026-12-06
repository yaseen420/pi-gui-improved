import { expect, test } from "@playwright/test";
import { sessionKey } from "@pi-gui/session-driver";
import type { SessionDriverEvent } from "@pi-gui/session-driver";
import type { TranscriptMessage } from "../../contracts/timeline-types";
import {
  appendAssistantDelta,
  appendThinkingDelta,
  applyTimelineEvent,
} from "../../electron/conversation/app-store-timeline";
import { withoutThinking } from "../../src/features/conversation/timeline-thinking";

const sessionRef = { workspaceId: "workspace", sessionId: "session" };
const key = sessionKey(sessionRef);
const timestamp = "2026-09-22T19:00:00.000Z";

function fixture() {
  const transcriptCache = new Map<string, readonly TranscriptMessage[]>();
  const state: Parameters<typeof applyTimelineEvent>[2] = {
    activeAssistantMessageBySession: new Map(),
    pendingAssistantMessageBySession: new Map(),
    activeThinkingBySession: new Map(),
    extensionToolLabels: () => new Map(),
    runningSinceBySession: new Map(),
    runMetricsBySession: new Map(),
  };
  return { transcriptCache, state };
}

function event<Type extends SessionDriverEvent["type"]>(
  type: Type,
  extra: Record<string, unknown> = {},
): Extract<SessionDriverEvent, { type: Type }> {
  return { type, sessionRef, timestamp, ...extra } as Extract<SessionDriverEvent, { type: Type }>;
}

const thinkingDeltas = (
  transcriptCache: Map<string, readonly TranscriptMessage[]>,
  state: Parameters<typeof applyTimelineEvent>[2],
  ...deltas: string[]
) => {
  for (const text of deltas)
    appendThinkingDelta(transcriptCache, state.activeThinkingBySession, sessionRef, text);
};

const kinds = (transcript: readonly TranscriptMessage[]) => transcript.map((item) => item.kind);

test("reasoning deltas accumulate into one row placed above the reply text", () => {
  const { transcriptCache, state } = fixture();
  thinkingDeltas(transcriptCache, state, "Reading the ", "failure. ");
  appendAssistantDelta(transcriptCache, state.activeAssistantMessageBySession, sessionRef, "Done.");

  const transcript = transcriptCache.get(key) ?? [];
  expect(kinds(transcript)).toEqual(["thinking", "message"]);
  expect(transcript[0]?.kind === "thinking" && transcript[0].text).toBe("Reading the failure. ");
  expect(state.activeThinkingBySession.size).toBe(1);
});

test("a tool row ends the open reasoning row, so the next burst starts a row below it", () => {
  const { transcriptCache, state } = fixture();
  thinkingDeltas(transcriptCache, state, "First plan.");
  applyTimelineEvent(transcriptCache, event("assistantMessageEnded"), state);
  applyTimelineEvent(
    transcriptCache,
    event("toolStarted", { toolName: "bash", callId: "call-1", input: { command: "pnpm test" } }),
    state,
  );
  thinkingDeltas(transcriptCache, state, "Second plan.");

  const transcript = transcriptCache.get(key) ?? [];
  expect(kinds(transcript)).toEqual(["thinking", "tool", "thinking"]);
  expect(transcript.map((item) => (item.kind === "thinking" ? item.text : item.kind))).toEqual([
    "First plan.",
    "tool",
    "Second plan.",
  ]);
});

test("a turn that produced no reasoning leaves no empty thinking row", () => {
  const { transcriptCache, state } = fixture();
  appendAssistantDelta(
    transcriptCache,
    state.activeAssistantMessageBySession,
    sessionRef,
    "Answer",
  );
  applyTimelineEvent(transcriptCache, event("assistantMessageEnded"), state);
  applyTimelineEvent(transcriptCache, event("runCompleted", { snapshot: {} }), state);

  const transcript = transcriptCache.get(key) ?? [];
  expect(kinds(transcript).filter((kind) => kind === "thinking")).toEqual([]);
  expect(state.activeThinkingBySession.size).toBe(0);
});

test("empty reasoning deltas never create a row", () => {
  const { transcriptCache, state } = fixture();
  thinkingDeltas(transcriptCache, state, "", "");

  expect(transcriptCache.get(key) ?? []).toEqual([]);
  expect(state.activeThinkingBySession.size).toBe(0);
});

test("the store appends streamed reasoning itself, so applyTimelineEvent never adds a row", () => {
  const { transcriptCache, state } = fixture();
  transcriptCache.set(key, []);
  applyTimelineEvent(
    transcriptCache,
    event("assistantThinkingDelta", { text: " streamed" }),
    state,
  );

  expect(transcriptCache.get(key) ?? []).toEqual([]);
});

test("Stop and a queued message close the open reasoning row", () => {
  for (const close of [
    event("queuedMessageStarted", {
      message: { id: "queued-1", text: "Next", createdAt: timestamp },
    }),
    event("sessionClosed", { reason: "manual" }),
  ] as const) {
    const { transcriptCache, state } = fixture();
    thinkingDeltas(transcriptCache, state, "Open reasoning");
    applyTimelineEvent(transcriptCache, close, state);
    thinkingDeltas(transcriptCache, state, "After");

    const transcript = transcriptCache.get(key) ?? [];
    expect(kinds(transcript).filter((kind) => kind === "thinking")).toEqual([
      "thinking",
      "thinking",
    ]);
  }
});

test("the Show thinking switch drops reasoning rows and keeps every other row in place", () => {
  const transcript: readonly TranscriptMessage[] = [
    { kind: "message", id: "u1", role: "user", text: "Ask", createdAt: timestamp },
    { kind: "thinking", id: "a1:thinking", text: "Planning", createdAt: timestamp },
    { kind: "message", id: "a1", role: "assistant", text: "Answer", createdAt: timestamp },
  ];

  expect(withoutThinking(transcript, { showThinking: false }).map((item) => item.id)).toEqual([
    "u1",
    "a1",
  ]);
  // On, and unset (an older snapshot), keep the caller's array identity so the timeline
  // publishes nothing new.
  expect(withoutThinking(transcript, { showThinking: true })).toBe(transcript);
  expect(withoutThinking(transcript, {})).toBe(transcript);
  expect(withoutThinking(undefined, { showThinking: false })).toEqual([]);
});
