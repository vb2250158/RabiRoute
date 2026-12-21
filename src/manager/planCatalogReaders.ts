/**
 * Keep the process budget independent of the number of resident catalogs.
 * Each role stays on one serial reader until its watchers and cache are gone.
 */
interface PlanReader {
  run(task: { type: "role_plan_release"; roleDir: string }): Promise<unknown>;
  stop(): Promise<void>;
}

type Group<T> = {
  pool: T;
  roles: Set<string>;
  releasing: Set<string>;
  retirement?: Promise<void>;
  retiring?: boolean;
};

export class PlanCatalogReaders<T extends PlanReader> {
  private readonly groups = new Set<Group<T>>();
  readonly maxRoles: number;

  constructor(private readonly maxReaders: number, private readonly rolesPerReader: number,
    private readonly createReader: () => T) {
    this.maxRoles = maxReaders * rolesPerReader;
  }

  acquire(roleDir: string) {
    // The first roles have dedicated readers. A larger working set shares
    // them evenly, keeping repeated scans of the same roles in memory.
    const group = this.select();
    group.roles.add(roleDir);
    let releasing: Promise<void> | undefined;
    return {
      pool: group.pool,
      release: () => releasing ??= this.release(group, roleDir).catch(error => {
        releasing = undefined;
        throw error;
      })
    };
  }

  private select(): Group<T> {
    if (this.groups.size < this.maxReaders) {
      const group = { pool: this.createReader(), roles: new Set<string>(), releasing: new Set<string>() };
      this.groups.add(group);
      return group;
    }
    let selected: Group<T> | undefined;
    for (const group of this.groups) {
      if (group.retiring || group.roles.size >= this.rolesPerReader) continue;
      if (!selected || group.roles.size < selected.roles.size) selected = group;
    }
    if (!selected) throw new Error("PLAN_CATALOG_CAPACITY");
    return selected;
  }

  private async release(group: Group<T>, roleDir: string): Promise<void> {
    group.releasing.add(roleDir);
    try {
      if (group.releasing.size === group.roles.size) {
        // Shutdown can race a queued role release. Stop the child once and let
        // every release join its exit even if it never replies to another task.
        group.retiring = true;
        group.retirement ??= group.pool.stop().then(() => {
          this.groups.delete(group);
        }).catch(error => {
          group.retirement = undefined;
          throw error;
        });
        await group.retirement;
      } else {
        try { await group.pool.run({ type: "role_plan_release", roleDir }); }
        catch (error) {
          if (!group.retirement) throw error;
          await group.retirement;
        }
      }
      group.roles.delete(roleDir);
    } finally {
      group.releasing.delete(roleDir);
    }
  }
}
