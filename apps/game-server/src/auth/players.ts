/**
 * Каталог игроков собственного auth (Sprint 2, issue 23): регистрация и
 * вход по email/пароль. Два бэкенда: in-memory (dev/тесты без БД) и
 * PostgreSQL (persistence/postgres.ts). Реальные deployments — только PG.
 */
import { ELO_START, eloUpdate } from "@hexrealms/game-domain";

export interface PlayerAccount {
  id: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

/** Строка рейтинговой таблицы (issue #17). */
export interface PvpStanding {
  playerId: string;
  rating: number;
  pvpWins: number;
  pvpLosses: number;
}

export interface PlayerDirectory {
  create(email: string, passwordHash: string): Promise<PlayerAccount>;
  findByEmail(email: string): Promise<PlayerAccount | undefined>;
  /**
   * Зачислить исход PvP-поединка (issue #17): Elo-обновление обоих игроков
   * (+1 к победам/поражениям). Возвращает новые значения обеих сторон.
   */
  recordPvpResult(
    winnerId: string,
    loserId: string,
  ): Promise<{ winner: PvpStanding; loser: PvpStanding }>;
  /** Топ рейтинга (issue #17); репутация открыта — без авторизации. */
  standings(limit: number): Promise<PvpStanding[]>;
  close?(): Promise<void>;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export class MemoryPlayerDirectory implements PlayerDirectory {
  private byEmail = new Map<string, PlayerAccount>();
  private standingsById = new Map<string, PvpStanding>();

  async create(email: string, passwordHash: string): Promise<PlayerAccount> {
    const key = normalizeEmail(email);
    if (this.byEmail.has(key)) throw new Error("email занят");
    const account: PlayerAccount = {
      id: crypto.randomUUID(),
      email: key,
      passwordHash,
      createdAt: new Date().toISOString(),
    };
    this.byEmail.set(key, account);
    this.standingsById.set(account.id, {
      playerId: account.id,
      rating: ELO_START,
      pvpWins: 0,
      pvpLosses: 0,
    });
    return account;
  }

  async findByEmail(email: string): Promise<PlayerAccount | undefined> {
    return this.byEmail.get(normalizeEmail(email));
  }

  async recordPvpResult(
    winnerId: string,
    loserId: string,
  ): Promise<{ winner: PvpStanding; loser: PvpStanding }> {
    const winner = this.standingsById.get(winnerId);
    const loser = this.standingsById.get(loserId);
    if (!winner || !loser) throw new Error("игрок не найден");
    const next = eloUpdate(winner.rating, loser.rating);
    winner.rating = next.winner;
    winner.pvpWins += 1;
    loser.rating = next.loser;
    loser.pvpLosses += 1;
    return { winner: { ...winner }, loser: { ...loser } };
  }

  async standings(limit: number): Promise<PvpStanding[]> {
    return [...this.standingsById.values()]
      .sort((a, b) => b.rating - a.rating)
      .slice(0, limit)
      .map((s) => ({ ...s }));
  }
}
