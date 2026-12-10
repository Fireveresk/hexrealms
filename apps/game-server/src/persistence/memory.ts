import type { DomainEvent } from "@hexrealms/game-contracts";
import type {
  CombatSnapshot,
  Persistence,
  SequencedEvent,
  WorldSnapshot,
} from "./types.js";

/** In-memory персистентность: dev и тесты. Живёт в пределах процесса. */
export class MemoryPersistence implements Persistence {
  private logs = new Map<string, SequencedEvent[]>();
  private snapshots = new Map<string, WorldSnapshot>();
  private commandResults = new Map<string, DomainEvent[]>();
  private combats = new Map<string, CombatSnapshot>();

  appendEvents(worldId: string, events: SequencedEvent[]): void {
    const log = this.logs.get(worldId) ?? [];
    log.push(...events);
    this.logs.set(worldId, log);
  }

  getEventLog(worldId: string): DomainEvent[] {
    return (this.logs.get(worldId) ?? []).map((e) => e.event);
  }

  saveSnapshot(snapshot: WorldSnapshot): void {
    this.snapshots.set(snapshot.worldId, snapshot);
  }

  getSnapshot(worldId: string): WorldSnapshot | undefined {
    return this.snapshots.get(worldId);
  }

  recordCommandResult(scopeKey: string, commandId: string, events: DomainEvent[]): void {
    this.commandResults.set(`${scopeKey}:${commandId}`, events);
  }

  getCommandResult(scopeKey: string, commandId: string): DomainEvent[] | undefined {
    return this.commandResults.get(`${scopeKey}:${commandId}`);
  }

  listSnapshotsByMember(playerId: string): WorldSnapshot[] {
    return [...this.snapshots.values()].filter((s) => s.memberIds.includes(playerId));
  }

  saveCombat(entry: CombatSnapshot): void {
    this.combats.set(entry.combatId, entry);
  }

  getCombat(combatId: string): CombatSnapshot | undefined {
    return this.combats.get(combatId);
  }
}
