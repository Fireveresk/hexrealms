/**
 * Каталог игроков собственного auth (Sprint 2, issue 23): регистрация и
 * вход по email/пароль. Два бэкенда: in-memory (dev/тесты без БД) и
 * PostgreSQL (persistence/postgres.ts). Реальные deployments — только PG.
 */
export interface PlayerAccount {
  id: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

export interface PlayerDirectory {
  create(email: string, passwordHash: string): Promise<PlayerAccount>;
  findByEmail(email: string): Promise<PlayerAccount | undefined>;
  close?(): Promise<void>;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export class MemoryPlayerDirectory implements PlayerDirectory {
  private byEmail = new Map<string, PlayerAccount>();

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
    return account;
  }

  async findByEmail(email: string): Promise<PlayerAccount | undefined> {
    return this.byEmail.get(normalizeEmail(email));
  }
}
