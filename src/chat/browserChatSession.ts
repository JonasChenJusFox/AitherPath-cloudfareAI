export type BrowserChatReview = {
  id: string;
  title: string;
  createdAt?: number;
  updatedAt: number;
  isDraft?: boolean;
};

export type BrowserChatSession = {
  activeChatId: string;
  reviews: BrowserChatReview[];
};

export type BrowserChatDeletion = {
  id: string;
  deletedAt: number;
};

/**
 * A browser-only "New chat" row has no createdAt value until it becomes a
 * real conversation. Dropping those placeholders on the next page load keeps
 * reloads and new tabs from filling the history with abandoned blank chats.
 */
export function isDisposableNewChat(review: BrowserChatReview) {
  return (
    review.createdAt === undefined &&
    review.title.trim().toLocaleLowerCase() === "new chat"
  );
}

/**
 * Start every document instance on its own empty chat while keeping meaningful
 * history available for explicit selection in the sidebar.
 */
export function beginFreshBrowserChatSession(
  storedReviews: BrowserChatReview[],
  createReview: () => BrowserChatReview,
  limit: number
): BrowserChatSession {
  const freshReview = createReview();
  const history = storedReviews.filter(
    (review) => review.id !== freshReview.id && !isDisposableNewChat(review)
  );

  return {
    activeChatId: freshReview.id,
    reviews: [freshReview, ...history].slice(0, Math.max(1, limit))
  };
}

/** Keep the server-created entry chat active while retaining the directory. */
export function activateFreshAccountChat(
  directoryReviews: BrowserChatReview[],
  freshReview: BrowserChatReview
): BrowserChatSession {
  return {
    activeChatId: freshReview.id,
    reviews: [
      freshReview,
      ...visibleAccountChatReviews(directoryReviews)
    ].filter(
      (review, index, reviews) =>
        reviews.findIndex(({ id }) => id === review.id) === index
    )
  };
}

export function visibleAccountChatReviews(
  directoryReviews: BrowserChatReview[],
  activeDraftId?: string
) {
  return directoryReviews.filter(
    (review) => !review.isDraft || review.id === activeDraftId
  );
}

/**
 * Merge independent tab snapshots without allowing a stale tab to overwrite a
 * newer conversation or resurrect a locally deleted one.
 */
export function mergeBrowserChatReviews(
  currentReviews: BrowserChatReview[],
  storedReviews: BrowserChatReview[],
  deletions: BrowserChatDeletion[],
  limit: number
) {
  const deletedAtById = new Map(
    deletions.map(({ id, deletedAt }) => [id, deletedAt])
  );
  const merged = new Map<string, BrowserChatReview>();

  for (const review of [...storedReviews, ...currentReviews]) {
    if (isDisposableNewChat(review)) continue;
    const deletedAt = deletedAtById.get(review.id);
    if (deletedAt !== undefined && review.updatedAt <= deletedAt) continue;

    const existing = merged.get(review.id);
    if (!existing || review.updatedAt >= existing.updatedAt) {
      merged.set(review.id, review);
    }
  }

  return [...merged.values()]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, Math.max(0, limit));
}
