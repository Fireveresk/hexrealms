/**
 * Звук (GH #6): mute-персистентность, подписки, выбор варианта,
 * no-op без AudioContext / в мьюте. Web Audio не эмулируем — play()
 * обязан отработать тихо в node-окружении тестов.
 */
import { describe, expect, it, beforeEach } from "vitest";
import { SOUND_FILES, SoundManager, type SoundName, type SoundStorage } from "./audio.js";

const ALL_SOUNDS: SoundName[] = ["hit", "hurt", "death", "reward", "click", "confirm", "error"];

/** In-memory стаб SoundStorage. */
function memStorage(): SoundStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

describe("SoundManager (GH #6)", () => {
  let storage: ReturnType<typeof memStorage>;

  beforeEach(() => {
    storage = memStorage();
  });

  it("mute: переключение, идемпотентность, persist, отписка", () => {
    const sm = new SoundManager(storage);
    expect(sm.isMuted()).toBe(false);

    let calls = 0;
    const unsub = sm.subscribe(() => calls++);

    sm.toggleMuted();
    expect(sm.isMuted()).toBe(true);
    expect(storage.data.get("hexrealms:muted")).toBe("1");
    expect(calls).toBe(1);

    // Идемпотентность: setMuted тем же значением — без уведомлений.
    sm.setMuted(true);
    expect(calls).toBe(1);

    sm.setMuted(false);
    expect(sm.isMuted()).toBe(false);
    expect(storage.data.get("hexrealms:muted")).toBe("0");
    expect(calls).toBe(2);

    unsub();
    sm.toggleMuted();
    expect(calls).toBe(2); // отписавшийся не получает события
  });

  it("состояние mute восстанавливается из storage", () => {
    storage.data.set("hexrealms:muted", "1");
    expect(new SoundManager(storage).isMuted()).toBe(true);
    expect(new SoundManager(null).isMuted()).toBe(false); // без storage — дефолт
  });

  it("pickFile: детерминированный выбор варианта в пределах списка", () => {
    const sm = new SoundManager(storage);
    for (const name of ALL_SOUNDS) {
      expect(SOUND_FILES[name]).toContain(sm.pickFile(name, 0));
      expect(SOUND_FILES[name]).toContain(sm.pickFile(name, 0.9999));
    }
    // hit имеет 2 варианта — разные края диапазона дают разные файлы.
    expect(sm.pickFile("hit", 0)).not.toBe(sm.pickFile("hit", 0.9999));
  });

  it("play: без AudioContext (node-тесты) — тихий no-op, промис резолвится", async () => {
    const sm = new SoundManager(storage);
    await expect(sm.play("click")).resolves.toBeUndefined();
    sm.setMuted(true);
    await expect(sm.play("click")).resolves.toBeUndefined();
  });
});
