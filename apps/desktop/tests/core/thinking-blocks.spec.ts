import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { SessionRef } from "@pi-gui/session-driver";
import {
  assertExists,
  createNamedThread,
  desktopShortcut,
  emitTestSessionEvent,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForTimelineLayout,
  waitForWorkspaceByPath,
  type DesktopHarness,
} from "../helpers/electron-app";

const firstThought = "Checking the config file first.";
const secondThought = "The switch lives in Appearance.";
const replyText = "Turn on Show thinking under Appearance.";

/**
 * Streams reasoning deltas and then reply text as one run, the way Pi orders them: the
 * reasoning of a message arrives before that message's text.
 */
async function streamThinkingRun(
  harness: DesktopHarness,
  window: Page,
  runTag: string,
): Promise<void> {
  const state = await getDesktopState(window);
  const workspace = state.workspaces.find((entry) => entry.id === state.selectedWorkspaceId);
  const session = workspace?.sessions.find((entry) => entry.id === state.selectedSessionId);
  assertExists(workspace, "Expected a selected workspace while streaming reasoning");
  assertExists(session, "Expected a selected session while streaming reasoning");

  const sessionRef = { workspaceId: workspace.id, sessionId: session.id } satisfies SessionRef;
  const workspacePayload = {
    workspaceId: workspace.id,
    path: workspace.path,
    displayName: workspace.name,
  };
  const runId = `${runTag}-run`;
  const startedAt = new Date().toISOString();

  await emitTestSessionEvent(harness, {
    type: "sessionUpdated",
    sessionRef,
    timestamp: startedAt,
    runId,
    snapshot: {
      ref: sessionRef,
      workspace: workspacePayload,
      title: session.title,
      status: "running",
      updatedAt: startedAt,
      preview: replyText,
      runningRunId: runId,
    },
  });

  // Two deltas share a run, so they must accumulate into one row rather than two.
  for (const [index, text] of [firstThought, `\n\n${secondThought}`].entries()) {
    await emitTestSessionEvent(harness, {
      type: "assistantThinkingDelta",
      sessionRef,
      timestamp: new Date(Date.now() + index * 1_000).toISOString(),
      runId,
      text,
    });
  }

  await emitTestSessionEvent(harness, {
    type: "assistantDelta",
    sessionRef,
    timestamp: new Date(Date.now() + 3_000).toISOString(),
    runId,
    text: replyText,
  });

  const completedAt = new Date(Date.now() + 4_000).toISOString();
  await emitTestSessionEvent(harness, {
    type: "runCompleted",
    sessionRef,
    timestamp: completedAt,
    runId,
    snapshot: {
      ref: sessionRef,
      workspace: workspacePayload,
      title: session.title,
      status: "idle",
      updatedAt: completedAt,
      preview: replyText,
    },
  });
}

async function setShowThinking(window: Page, enabled: boolean): Promise<void> {
  await window.keyboard.press(desktopShortcut(","));
  await expect(window.getByTestId("settings-surface")).toBeVisible();
  await window.getByRole("button", { name: "Appearance", exact: true }).click();

  const toggle = window.getByLabel("Show thinking");
  await expect(toggle).toBeEnabled();
  if ((await toggle.isChecked()) !== enabled) {
    await toggle.click();
  }
  await expect(toggle).toBeChecked({ checked: enabled });
}

async function openThreadThroughPalette(window: Page, title: string): Promise<void> {
  await window.keyboard.press(desktopShortcut("K"));
  await expect(window.getByTestId("command-palette-input")).toBeFocused();
  await window.keyboard.type(title);
  await window.keyboard.press("Enter");
  await expect(window.locator(".chat-header__title")).toHaveText(title);
}

test("streams reasoning into one row above its reply, and opens on click", async () => {
  test.setTimeout(120_000);

  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("thinking-blocks-stream");
  const threadTitle = "Reasoning thread";
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, threadTitle);
    await setShowThinking(window, true);
    await openThreadThroughPalette(window, threadTitle);

    await streamThinkingRun(harness, window, "thinking-stream");
    await waitForTimelineLayout(window);

    const rows = window.getByTestId("timeline-thinking");
    await expect(rows).toHaveCount(1);

    // Collapsed by default: the label is there, the reasoning is not.
    const header = rows.getByRole("button", { name: "Thinking", expanded: false });
    await expect(header).toBeVisible();
    await expect(window.locator(".timeline-thinking__body")).toHaveCount(0);

    // Reasoning sits above the reply it produced, as terminal pi orders it.
    const thinkingBox = await rows.boundingBox();
    const replyBox = await window.getByText(replyText).first().boundingBox();
    assertExists(thinkingBox, "Expected the thinking row to be laid out");
    assertExists(replyBox, "Expected the reply row to be laid out");
    expect(thinkingBox.y).toBeLessThan(replyBox.y);

    await header.click();
    const body = window.locator(".timeline-thinking__body");
    await expect(body).toHaveCount(1);
    await expect(body).toContainText(firstThought);
    await expect(body).toContainText(secondThought);
    await expect(window.getByLabel("Copy thinking")).toBeVisible();

    // The deltas of one run coalesced into one row, not two.
    await expect(rows).toHaveCount(1);
    await rows.getByRole("button", { name: "Thinking", expanded: true }).click();
    await expect(body).toHaveCount(0);
  } finally {
    await harness.close();
  }
});

test("Show thinking hides reasoning rows and restores them without a reload", async () => {
  test.setTimeout(120_000);

  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("thinking-blocks-toggle");
  const threadTitle = "Toggle thread";
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, threadTitle);

    // Reasoning rows are on by default, as they are in terminal pi.
    await streamThinkingRun(harness, window, "thinking-on");
    await openThreadThroughPalette(window, threadTitle);
    await waitForTimelineLayout(window);
    await expect(window.getByTestId("timeline-thinking")).toHaveCount(1);
    await expect(window.getByText(replyText)).toBeVisible();

    // Settings replaces the conversation surface, so return to the thread to read the timeline.
    await setShowThinking(window, false);
    await openThreadThroughPalette(window, threadTitle);
    await waitForTimelineLayout(window);
    await expect(window.getByTestId("timeline-thinking")).toHaveCount(0);
    // Only the reasoning row left; the reply stayed where it was.
    await expect(window.getByText(replyText)).toBeVisible();

    await setShowThinking(window, true);
    await openThreadThroughPalette(window, threadTitle);
    await waitForTimelineLayout(window);
    await expect(window.getByTestId("timeline-thinking")).toHaveCount(1);
    await expect(window.locator(".timeline-thinking__body")).toHaveCount(0);
    await expect(window.getByText(replyText)).toBeVisible();

    const persisted = JSON.parse(await readFile(join(userDataDir, "ui-state.json"), "utf8")) as {
      readonly showThinking?: unknown;
    };
    expect(persisted.showThinking).toBe(true);
  } finally {
    await harness.close();
  }
});
