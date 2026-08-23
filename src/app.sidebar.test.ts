import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SidebarContent } from "./app";

function renderSidebar(
  resumeStatus: {
    state: "idle" | "loading" | "success" | "error";
    message: string;
  } = { state: "idle", message: "" },
  sections: "all" | "history" | "setup" = "all"
) {
  const noop = () => undefined;
  return renderToStaticMarkup(
    createElement(SidebarContent, {
      sections,
      reviews: [
        {
          id: "chat_00000000-0000-4000-8000-000000000001",
          title: "Previous application",
          updatedAt: Date.UTC(2026, 7, 23)
        }
      ],
      activeChatId: "chat_00000000-0000-4000-8000-000000000001",
      gmailStatus: { configured: true, connected: false },
      userId: "local_user_test1234",
      editingChatId: null,
      editingTitle: "",
      editInputRef: createRef<HTMLInputElement>(),
      setEditingTitle: noop,
      createNewChat: noop,
      selectChat: noop,
      startEditingReview: noop,
      saveEditingReview: noop,
      cancelEditingReview: noop,
      deleteReview: noop,
      disconnectGmail: noop,
      loginWithGoogle: noop,
      accountSyncState: "idle",
      accountSyncError: null,
      linkedInStatus: { authenticated: false, connecting: false },
      connectLinkedIn: noop,
      uploadResume: async () => undefined,
      resumeStatus
    })
  );
}

describe("career workspace sidebar", () => {
  it("keeps chat history and profile actions in independent regions", () => {
    const html = renderSidebar();
    const historyStart = html.indexOf('class="sidebar-history-section"');
    const setupStart = html.indexOf('class="sidebar-setup-section"');

    expect(historyStart).toBeGreaterThan(-1);
    expect(setupStart).toBeGreaterThan(historyStart);

    const historyRegion = html.slice(historyStart, setupStart);
    const setupRegion = html.slice(setupStart);
    expect(historyRegion).toContain("Chat history");
    expect(historyRegion).toContain("Previous application");
    expect(historyRegion).toContain("New chat");
    expect(historyRegion).not.toContain("Upload resume");

    expect(setupRegion).toContain("Workspace setup");
    expect(setupRegion).toContain("Log in with Google");
    expect(setupRegion).toContain("Upload resume");
    expect(setupRegion).toContain("Connect LinkedIn");
    expect(setupRegion).not.toContain("Previous application");
  });

  it("supports independent desktop history and setup sidebars", () => {
    const historyHtml = renderSidebar(undefined, "history");
    const setupHtml = renderSidebar(undefined, "setup");

    expect(historyHtml).toContain("career-sidebar-history");
    expect(historyHtml).toMatch(/sidebar-setup-section[^>]*hidden=""/);
    expect(setupHtml).toContain("career-sidebar-setup");
    expect(setupHtml).toMatch(/career-sidebar-brand[^>]*hidden=""/);
    expect(setupHtml).toMatch(/sidebar-history-section[^>]*hidden=""/);
  });

  it("disables resume upload until the user is signed in", () => {
    const html = renderSidebar();
    expect(html).toMatch(
      /<button[^>]*class="sidebar-setup-action"[^>]*disabled=""[^>]*>/
    );
  });

  it("shows an explicit loading state without a false success indicator", () => {
    const html = renderSidebar({
      state: "loading",
      message: "Extracting and indexing your resume..."
    });

    expect(html).toContain("Processing resume");
    expect(html).toContain("sidebar-action-loading");
    expect(html).not.toContain("Resume ready");
    expect(html).not.toContain("sidebar-action-success");
  });
});
