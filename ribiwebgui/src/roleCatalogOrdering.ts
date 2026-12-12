import type { RoleSummary } from "./stores/roleStore";

/** Saved conversational activity in Unix milliseconds; zero means unknown. */
export function roleActivityAt({ lastActiveAt }: { lastActiveAt?: number }): number {
  return typeof lastActiveAt === "number" && Number.isSafeInteger(lastActiveAt) ? Math.max(0, lastActiveAt) : 0;
}

export function sortRolesByLastActive(roles: readonly RoleSummary[]): RoleSummary[] {
  return [...roles].sort((left, right) => roleActivityAt(right) - roleActivityAt(left)
    || left.title.localeCompare(right.title) || left.roleId.localeCompare(right.roleId));
}

/**
 * Order role cards across every computer by the same newest-activity rule.
 * Cards without a role (routes that own no persona) keep their place at the end;
 * `stability` keeps equal-activity cards in the caller's device order.
 */
export function sortRoleCardsByLastActive<T extends { role?: { lastActiveAt?: number } }>(
  cards: readonly T[],
  stability: (card: T) => readonly (string | number)[] = () => []
): T[] {
  const key = (card: T) => stability(card);
  return cards
    .map((card, index) => ({ card, index, key: key(card) }))
    .sort((left, right) => {
      const roleDifference = roleActivityAt(right.card.role ?? {}) - roleActivityAt(left.card.role ?? {});
      if (roleDifference) return roleDifference;
      // Routes without a persona have no saved conversation, so they follow the role cards.
      const leftRoleless = left.card.role ? 1 : 0;
      const rightRoleless = right.card.role ? 1 : 0;
      if (leftRoleless !== rightRoleless) return leftRoleless - rightRoleless;
      for (let position = 0; position < Math.min(left.key.length, right.key.length); position++) {
        const difference = String(left.key[position]).localeCompare(String(right.key[position]));
        if (difference) return difference;
      }
      return left.index - right.index;
    })
    .map(entry => entry.card);
}
