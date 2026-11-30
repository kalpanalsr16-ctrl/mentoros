const SESSION_TTL_MS = 30 * 60 * 1000;

type Entry = { studentId: string; expiresAt: number; startedAt: number };

/**
 * Remembers which student opened each Tavus conversation so DELETE can only
 * end a session its owner created. In-memory, like the usage limiter: if the
 * instance restarts, the session simply expires on Tavus's own inactivity
 * timeout and the client sees a clean failure.
 */
export function createAvatarSessionRegistry(now: () => number = Date.now) {
  const sessions = new Map<string, Entry>();

  function prune() {
    const current = now();
    for (const [conversationId, entry] of sessions) {
      if (entry.expiresAt <= current) sessions.delete(conversationId);
    }
  }

  return {
    register(conversationId: string, studentId: string) {
      prune();
      const startedAt = now();
      sessions.set(conversationId, { studentId, expiresAt: startedAt + SESSION_TTL_MS, startedAt });
    },
    isOwnedBy(conversationId: string, studentId: string): boolean {
      prune();
      return sessions.get(conversationId)?.studentId === studentId;
    },
    /** Milestone B: how long this session has been open, for the demo voice-duration cap. Null once pruned/removed. */
    startedAtFor(conversationId: string): number | null {
      prune();
      return sessions.get(conversationId)?.startedAt ?? null;
    },
    remove(conversationId: string) {
      sessions.delete(conversationId);
    },
    /** Removes and returns every live session a student still holds, so a new one can replace them. */
    takeAllFor(studentId: string): string[] {
      prune();
      const taken: string[] = [];
      for (const [conversationId, entry] of sessions) {
        if (entry.studentId === studentId) {
          taken.push(conversationId);
          sessions.delete(conversationId);
        }
      }
      return taken;
    },
  };
}

export const avatarSessionRegistry = createAvatarSessionRegistry();
