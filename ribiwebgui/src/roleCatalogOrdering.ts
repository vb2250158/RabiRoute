import type { RoleSummary } from "./stores/roleStore";

export function sortRolesByLastActive(roles: readonly RoleSummary[]): RoleSummary[] {
  const activity = ({ lastActiveAt }: RoleSummary) =>
    typeof lastActiveAt === "number" && Number.isSafeInteger(lastActiveAt) ? Math.max(0, lastActiveAt) : 0;
  return [...roles].sort((left, right) => activity(right) - activity(left)
    || left.title.localeCompare(right.title) || left.roleId.localeCompare(right.roleId));
}
