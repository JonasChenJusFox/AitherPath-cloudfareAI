import { describe, expect, it } from "vitest";
import {
  activateFreshAccountChat,
  beginFreshBrowserChatSession,
  isDisposableNewChat,
  mergeBrowserChatReviews,
  visibleAccountChatReviews,
  type BrowserChatReview
} from "./browserChatSession";

function review(
  id: string,
  title: string,
  updatedAt: number,
  createdAt?: number
): BrowserChatReview {
  return {
    id,
    title,
    updatedAt,
    ...(createdAt !== undefined ? { createdAt } : {})
  };
}

describe("browser chat session", () => {
  it("starts on a unique fresh chat and preserves meaningful history", () => {
    const session = beginFreshBrowserChatSession(
      [
        review("blank", "New chat", 300),
        review("applied", "Apply to Palantir", 200),
        review("renamed", "Career planning", 100)
      ],
      () => review("fresh", "New chat", 400),
      30
    );

    expect(session.activeChatId).toBe("fresh");
    expect(session.reviews.map(({ id }) => id)).toEqual([
      "fresh",
      "applied",
      "renamed"
    ]);
  });

  it("keeps server-created New chat records because they are real history", () => {
    const serverReview = review("server", "New chat", 200, 200);
    const session = beginFreshBrowserChatSession(
      [serverReview],
      () => review("fresh", "New chat", 300),
      30
    );

    expect(session.reviews).toEqual([
      review("fresh", "New chat", 300),
      serverReview
    ]);
    expect(isDisposableNewChat(serverReview)).toBe(false);
  });

  it("always keeps the active chat even when the history limit is invalid", () => {
    const session = beginFreshBrowserChatSession(
      [review("old", "Old chat", 1)],
      () => review("fresh", "New chat", 2),
      0
    );

    expect(session.reviews.map(({ id }) => id)).toEqual(["fresh"]);
  });

  it("does not mutate history and avoids an accidental id collision", () => {
    const stored = [
      review("fresh", "Previously used chat", 2, 1),
      review("old", "Old chat", 1, 1)
    ];
    const snapshot = structuredClone(stored);

    const session = beginFreshBrowserChatSession(
      stored,
      () => review("fresh", "New chat", 3),
      30
    );

    expect(stored).toEqual(snapshot);
    expect(session.reviews.map(({ id }) => id)).toEqual(["fresh", "old"]);
  });

  it("uses a different active id for separate page bootstraps", () => {
    let sequence = 0;
    const create = () => review(`fresh-${++sequence}`, "New chat", sequence);

    const first = beginFreshBrowserChatSession([], create, 30);
    const second = beginFreshBrowserChatSession([], create, 30);

    expect(first.activeChatId).not.toBe(second.activeChatId);
  });

  it("activates the account entry chat without losing server history", () => {
    const old = review("old", "Previous application", 1, 1);
    const fresh = { ...review("fresh", "New chat", 2, 2), isDraft: true };
    const otherTabDraft = {
      ...review("other-draft", "New chat", 3, 3),
      isDraft: true
    };

    const session = activateFreshAccountChat(
      [old, fresh, otherTabDraft],
      fresh
    );

    expect(session.activeChatId).toBe("fresh");
    expect(session.reviews).toEqual([fresh, old]);
  });

  it("merges independent tab snapshots instead of overwriting them", () => {
    const firstTab = review("first", "First tab", 20, 10);
    const secondTab = review("second", "Second tab", 30, 15);

    const merged = mergeBrowserChatReviews([secondTab], [firstTab], [], 30);

    expect(merged).toEqual([secondTab, firstTab]);
  });

  it("does not resurrect a stale chat after another tab deletes it", () => {
    const stale = review("deleted", "Old chat", 20, 10);

    const merged = mergeBrowserChatReviews(
      [stale],
      [],
      [{ id: stale.id, deletedAt: 21 }],
      30
    );

    expect(merged).toEqual([]);
  });

  it("hides other tabs' unused account drafts", () => {
    const used = review("used", "Application research", 1, 1);
    const ownDraft = {
      ...review("own", "New chat", 3, 3),
      isDraft: true
    };
    const otherDraft = {
      ...review("other", "New chat", 2, 2),
      isDraft: true
    };

    expect(
      visibleAccountChatReviews([used, ownDraft, otherDraft], ownDraft.id)
    ).toEqual([used, ownDraft]);
  });
});
