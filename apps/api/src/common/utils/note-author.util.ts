export type NoteAuthorSummary = {
  id: string;
  displayName: string;
  email: string;
};

type UserAuthorRow = {
  id: string;
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string;
};

type UserFindManyClient = {
  user?: {
    findMany?: (args: {
      where: { id: { in: string[] } };
      select: {
        id: true;
        displayName: true;
        firstName: true;
        lastName: true;
        email: true;
      };
    }) => Promise<UserAuthorRow[]>;
  };
};

function resolveAuthorName(user: UserAuthorRow): string {
  const display = user.displayName?.trim();
  if (display) {
    return display;
  }
  const full = [user.firstName, user.lastName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return full || user.email;
}

/**
 * Single batched User lookup to enrich append-only OrderNote / SubscriptionNote
 * responses with additive `authorName` and `author` metadata (zero N+1 queries).
 */
export async function enrichNotesWithAuthors<
  T extends { authorUserId: string },
>(
  client: UserFindManyClient,
  notes: T[],
): Promise<
  Array<
    T & {
      authorName: string | null;
      author: NoteAuthorSummary | null;
    }
  >
> {
  if (notes.length === 0) {
    return [];
  }
  const findMany = client.user?.findMany;
  if (typeof findMany !== 'function') {
    return notes.map((note) => ({
      ...note,
      authorName: null,
      author: null,
    }));
  }

  const authorIds = Array.from(
    new Set(notes.map((n) => n.authorUserId).filter(Boolean)),
  );
  if (authorIds.length === 0) {
    return notes.map((note) => ({
      ...note,
      authorName: null,
      author: null,
    }));
  }

  const users = await findMany({
    where: { id: { in: authorIds } },
    select: {
      id: true,
      displayName: true,
      firstName: true,
      lastName: true,
      email: true,
    },
  });
  const byId = new Map<string, NoteAuthorSummary>();
  for (const u of users) {
    byId.set(u.id, {
      id: u.id,
      displayName: resolveAuthorName(u),
      email: u.email,
    });
  }

  return notes.map((note) => {
    const author = byId.get(note.authorUserId) ?? null;
    return {
      ...note,
      authorName: author?.displayName ?? null,
      author,
    };
  });
}
