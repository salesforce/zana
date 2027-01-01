export class ProgramCapacity {
  private slots = new Map<object, Map<string, number>>();
  change(owner: object, id: string, expires: number, limit: number, now = Date.now()) {
    for (const [session, leases] of this.slots) {
      for (const [key, deadline] of leases) if (deadline <= now) leases.delete(key);
      if (!leases.size) this.slots.delete(session);
    }
    const leases = this.slots.get(owner) ?? new Map<string, number>();
    if (!expires) {
      leases.delete(id);
      if (!leases.size) this.slots.delete(owner);
      return true;
    }
    if (expires <= now || expires > now + 3600000) return false;
    if (leases.has(id)) return leases.get(id) === expires;
    const max = Number.isInteger(limit) && limit >= 1 && limit <= 32 ? limit : 8;
    if (leases.size >= 4 || [...this.slots.values()].reduce((n, set) => n + set.size, 0) >= max)
      return false;
    leases.set(id, expires);
    this.slots.set(owner, leases);
    return true;
  }
  release(owner: object) {
    this.slots.delete(owner);
  }
}
