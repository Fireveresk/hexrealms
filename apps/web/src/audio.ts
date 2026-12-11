/**
 * Звук (GH #6, фаза 3): Web Audio SFX из CC0-набора дефолтного пака
 * (public/audio/classic, см. CREDITS.txt). Менеджер — синглтон вне
 * React-стора: декодированные буферы и AudioContext не должны дёргать
 * рендер. Mute хранится в localStorage и дублируется подписчикам
 * (HUD-переключатель через useSyncExternalStore).
 *
 * Политика автоплея: AudioContext создаётся лениво при первом play()
 * (внутри пользовательского жеста — клика) и resume() при suspended;
 * до жеста звук просто не играет, ошибок нет.
 */
export type SoundName =
  | "hit" // урон по врагу (удар игрока)
  | "hurt" // урон по игроку
  | "death" // падение врага
  | "reward" // награды за победу
  | "click" // UI-переключатели
  | "confirm" // левел-ап / выбор усиления
  | "error"; // поражение

/** Роли → варианты файлов (случайный выбор против однообразия). */
export const SOUND_FILES: Record<SoundName, string[]> = {
  hit: ["/audio/classic/punch-medium-1.ogg", "/audio/classic/punch-medium-2.ogg"],
  hurt: ["/audio/classic/punch-heavy-1.ogg"],
  death: ["/audio/classic/soft-heavy-1.ogg", "/audio/classic/soft-heavy-2.ogg"],
  reward: ["/audio/classic/coins.ogg"],
  click: ["/audio/classic/click.ogg"],
  confirm: ["/audio/classic/confirm.ogg"],
  error: ["/audio/classic/error.ogg"],
};

const MUTE_KEY = "hexrealms:muted";
/** Умолчание громкости: SFX короткие, не должны душить интерфейс. */
const GAIN = 0.6;

/** Минимальный storage-контракт (localStorage в браузере; стаб в тестах). */
export interface SoundStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): SoundStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null; // обращение к localStorage может кидать (приватный режим)
  }
}

export class SoundManager {
  private ctx: AudioContext | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private mutedFlag: boolean;
  private listeners = new Set<() => void>();
  private readonly storage: SoundStorage | null;

  constructor(storage: SoundStorage | null = defaultStorage()) {
    this.storage = storage;
    this.mutedFlag = storage?.getItem(MUTE_KEY) === "1";
  }

  isMuted(): boolean {
    return this.mutedFlag;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setMuted(muted: boolean): void {
    if (this.mutedFlag === muted) return;
    this.mutedFlag = muted;
    try {
      this.storage?.setItem(MUTE_KEY, muted ? "1" : "0");
    } catch {
      // переполнение/приватный режим — флаг живёт только в памяти.
    }
    for (const l of this.listeners) l();
  }

  toggleMuted(): void {
    this.setMuted(!this.mutedFlag);
  }

  /** Файл-вариант роли (детерминированно тестируется через rand). */
  pickFile(name: SoundName, rand: number = Math.random()): string {
    const files = SOUND_FILES[name];
    return files[Math.min(files.length - 1, Math.floor(rand * files.length))]!;
  }

  async play(name: SoundName): Promise<void> {
    if (this.mutedFlag) return;
    if (typeof AudioContext === "undefined") return; // тесты/SSR — без звука
    try {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const buffer = await this.loadBuffer(ctx, this.pickFile(name));
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = GAIN;
      source.connect(gain);
      gain.connect(ctx.destination);
      source.start();
    } catch (err) {
      // Звук — украшение: отсутствие декодера/сети не должно ломать игру.
      console.warn(`[audio] не удалось сыграть "${name}"`, err);
    }
  }

  private ensureContext(): AudioContext | null {
    if (!this.ctx) this.ctx = new AudioContext();
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  private async loadBuffer(ctx: AudioContext, file: string): Promise<AudioBuffer> {
    const cached = this.buffers.get(file);
    if (cached) return cached;
    const response = await fetch(file);
    if (!response.ok) throw new Error(`${response.status} для ${file}`);
    const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
    this.buffers.set(file, buffer);
    return buffer;
  }
}

export const sounds = new SoundManager();

/** Короткая шпаргалка для UI: звук клика не мутится внутри play(). */
export function playSound(name: SoundName): void {
  void sounds.play(name);
}
