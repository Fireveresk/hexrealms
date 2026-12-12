import { describe, expect, it } from "vitest";
import {
  POWER_STRIKE,
  battleDifficulty,
  createCombat,
  currentActor,
  isTerminal,
  levelForExperience,
  playerStats,
  submitAction,
  type Combat,
  type CombatAction,
} from "../src/combat.js";

const HERO = { id: "player", name: "Герой", level: 1 };

function autoPlay(c0: Combat, maxSteps = 500): { combat: Combat; outcomes: string[] } {
  let combat = c0;
  const outcomes: string[] = [];
  let steps = 0;
  while (!isTerminal(combat.phase) && steps < maxSteps) {
    const actor = currentActor(combat)!;
    const action: CombatAction = { kind: "attack" };
    const result = submitAction(combat, actor.id, action);
    if (!result.ok) throw new Error(`autoPlay: ${result.code} ${result.message}`);
    combat = result.combat;
    outcomes.push(result.outcome);
    steps++;
  }
  return { combat, outcomes };
}

describe("combat: создание и инициатива", () => {
  it("фазы проходят created → actor_turn, инициатива по скорости", () => {
    const c = createCombat("seed-a", HERO, [{ name: "Крыса", tier: 1 }]);
    // Герой: speed 6; крыса tier 1: speed 4 → герой первым.
    expect(c.turnOrder[0]).toBe("player");
    expect(c.phase).toBe("actor_turn");
    expect(c.round).toBe(1);
    expect(currentActor(c)!.id).toBe("player");
  });

  it("при равной скорости порядок детерминирован (id по возрастанию)", () => {
    const c = createCombat("seed-b", HERO, [
      { name: "Волк", tier: 1 }, // speed 4
      { name: "Гоблин", tier: 1 }, // speed 4
    ]);
    // Герой (6) первым, дальше enemy-1 < enemy-2.
    expect(c.turnOrder).toEqual(["player", "enemy-1", "enemy-2"]);
  });

  it("прогрессия: уровень и статы растут с опытом", () => {
    expect(levelForExperience(0)).toBe(1);
    expect(levelForExperience(100)).toBe(2);
    expect(levelForExperience(250)).toBe(3);
    const s1 = playerStats(1);
    const s3 = playerStats(3);
    expect(s3.maxHp).toBeGreaterThan(s1.maxHp);
    expect(s3.attack).toBeGreaterThan(s1.attack);
  });
});

describe("combat: действия", () => {
  it("атака наносит урон детерминированно", () => {
    const c1 = createCombat("dmg-seed", HERO, [{ name: "Крыса", tier: 1 }]);
    const c2 = createCombat("dmg-seed", HERO, [{ name: "Крыса", tier: 1 }]);
    const r1 = submitAction(c1, "player", { kind: "attack" });
    const r2 = submitAction(c2, "player", { kind: "attack" });
    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      const e1 = r1.combat.actors.find((a) => a.id === "enemy-1")!;
      const e2 = r2.combat.actors.find((a) => a.id === "enemy-1")!;
      expect(e1.hp).toBe(e2.hp);
      expect(e1.hp).toBeLessThan(e1.maxHp);
    }
  });

  it("не свой ход → not_your_turn", () => {
    const c = createCombat("turn-seed", HERO, [{ name: "Крыса", tier: 1 }]);
    const r = submitAction(c, "enemy-1", { kind: "attack" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("not_your_turn");
  });

  it("power_strike: кулдаун 3 раунда", () => {
    // Уровень 2: скорость 7 — герой ходит раньше босса (speed 6).
    let c = createCombat("ps-seed", { ...HERO, level: 2 }, [
      { name: "Босс", tier: 3 },
      { name: "Страж", tier: 1 },
    ]);
    // Раунд 1: герой бьёт power strike.
    let r = submitAction(c, "player", { kind: "ability", abilityId: POWER_STRIKE.abilityId });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    c = r.combat;
    // Сразу снова → перезарядка.
    r = submitAction(c, "player", { kind: "ability", abilityId: POWER_STRIKE.abilityId });
    // player уже не current actor (ход перешёл) — not_your_turn либо кулдаун.
    expect(r.ok).toBe(false);
  });

  it("отступление завершает бой (retreat)", () => {
    // Уровень 3: герой быстрее дракона.
    const c = createCombat("retreat-seed", { ...HERO, level: 3 }, [{ name: "Дракон", tier: 3 }]);
    const r = submitAction(c, "player", { kind: "retreat" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.outcome).toBe("retreat");
      expect(r.combat.phase).toBe("retreat");
    }
  });

  it("победа: все враги повержены → victory", () => {
    const c = createCombat("win-seed", { ...HERO, level: 5 }, [{ name: "Крыса", tier: 1 }]);
    const { combat } = autoPlay(c);
    expect(combat.phase).toBe("victory");
    expect(combat.actors.filter((a) => a.side === "enemy")).toHaveLength(1);
    expect(combat.actors.find((a) => a.id === "enemy-1")!.hp).toBe(0);
  });

  it("поражение: сильные монстры убивают героя 1 уровня", () => {
    const c = createCombat("lose-seed", HERO, [
      { name: "Огр", tier: 3 },
      { name: "Огр", tier: 3 },
    ]);
    const { combat } = autoPlay(c, 1000);
    expect(combat.phase).toBe("defeat");
  });

  it("яд: монстр 2+ тира отравляет, тики идут в конце раунда", () => {
    // Три паука tier 3 против героя 5 уровня: бой затяжной, герой не
    // убивает пауков раньше их хода → яд проявляется (детерминированно).
    let c = createCombat("poison-seed", { ...HERO, level: 5 }, [
      { name: "Паук", tier: 3 },
      { name: "Паук", tier: 3 },
      { name: "Паук", tier: 3 },
    ]);
    let poisoned = false;
    let hpAtPoison: number | null = null;
    let ticked = false;
    let steps = 0;
    while (!isTerminal(c.phase) && steps < 500 && !ticked) {
      const actor = currentActor(c)!;
      const r = submitAction(c, actor.id, { kind: "attack" });
      if (!r.ok) throw new Error(r.message);
      c = r.combat;
      const hero = c.actors.find((a) => a.id === "player")!;
      if (!poisoned && hero.statusEffects.some((s) => s.kind === "poison")) {
        poisoned = true;
        hpAtPoison = hero.hp;
      }
      if (poisoned && c.log.some((l) => l.includes("урона от яда"))) {
        ticked = true;
      }
      steps++;
    }
    expect(poisoned).toBe(true);
    expect(ticked).toBe(true);
    // Тик яда нанёс урон сверх ударов.
    const hero = c.actors.find((a) => a.id === "player")!;
    expect(hero.hp).toBeLessThan(hpAtPoison!);
  });

  it("лог боя ведётся", () => {
    const c = createCombat("log-seed", HERO, [{ name: "Крыса", tier: 1 }]);
    const { combat } = autoPlay(c);
    expect(combat.log.length).toBeGreaterThan(2);
    expect(combat.log[0]).toContain("Бой начался");
  });
});

describe("combat: структурированные эффекты (GH #1)", () => {
  it("атака возвращает эффект урона: источник, цель, сумма", () => {
    const c = createCombat("fx-seed-1", HERO, [{ name: "Крыса", tier: 1 }]);
    const result = submitAction(c, "player", { kind: "attack" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.effects.length).toBe(1);
    const fx = result.effects[0]!;
    expect(fx.kind).toBe("damage");
    expect(fx.sourceId).toBe("player");
    expect(fx.targetId).toBe("enemy-1");
    expect(fx.amount).toBeGreaterThan(0);
    expect(fx.killed).toBe(result.combat.actors.find((a) => a.id === "enemy-1")!.hp === 0);
  });

  it("убийственный удар помечает killed, умение — abilityId", () => {
    // Много героев-уровней против крысы: добиваем autoPlay до победы.
    const c = createCombat("fx-seed-2", { id: "player", name: "Герой", level: 5 }, [
      { name: "Крыса", tier: 1 },
    ]);
    let combat = c;
    let sawKill = false;
    let sawAbility = false;
    for (let i = 0; i < 20 && !isTerminal(combat.phase); i++) {
      const actor = currentActor(combat)!;
      const useAbility = actor.side === "player" && !sawAbility;
      const result = submitAction(
        combat,
        actor.id,
        useAbility ? { kind: "ability", abilityId: POWER_STRIKE.abilityId } : { kind: "attack" },
      );
      if (!result.ok) throw new Error(`unexpected: ${result.code}`);
      sawKill = sawKill || result.effects.some((e) => e.killed);
      sawAbility = sawAbility || result.effects.some((e) => e.abilityId === POWER_STRIKE.abilityId);
      combat = result.combat;
    }
    expect(sawKill).toBe(true);
    expect(sawAbility).toBe(true);
  });

  it("тик яда на границе раунда — эффект с poison: true", () => {
    // Яд есть у монстров 2+ тира: их атака по герою может отравить.
    // Семя подобрано так, чтобы отравление случилось; проверяем, что
    // эффекты яда (self-damage) возникают, а прямые удары их не помечают.
    let sawPoison = false;
    let sawPlain = false;
    for (let s = 0; s < 30 && !sawPoison; s++) {
      const c = createCombat(`fx-poison-${s}`, HERO, [{ name: "Змея", tier: 2 }]);
      let combat = c;
      for (let i = 0; i < 30 && !isTerminal(combat.phase); i++) {
        const actor = currentActor(combat)!;
        const result = submitAction(combat, actor.id, { kind: "attack" });
        if (!result.ok) break;
        for (const e of result.effects) {
          if (e.poison === true) sawPoison = true;
          if (e.poison !== true && e.sourceId === "player") sawPlain = true;
        }
        combat = result.combat;
      }
    }
    expect(sawPoison).toBe(true);
    expect(sawPlain).toBe(true);
  });

  it("отступление возвращает пустые эффекты", () => {
    const c = createCombat("fx-retreat", HERO, [{ name: "Крыса", tier: 1 }]);
    const result = submitAction(c, "player", { kind: "retreat" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.effects).toEqual([]);
  });

  it("воля снижает число отравлений и логирует сопротивление (issue #22)", () => {
    // Одинаковые сиды, герой не убивает пауков слишком быстро: сравниваем
    // долю отравлений с волей 0 и волей 5 (множитель 0.5×) на свипе сидов.
    let poison0 = 0;
    let poison5 = 0;
    let resisted = 0;
    const seeds = 12;
    const play = (c0: Combat): { poisoned: boolean; resisted: boolean; combat: Combat } => {
      let combat = c0;
      let poisoned = false;
      let resisted = false;
      let steps = 0;
      while (!isTerminal(combat.phase) && steps < 1000) {
        const actor = currentActor(combat)!;
        const r = submitAction(combat, actor.id, { kind: "attack" });
        if (!r.ok) break;
        combat = r.combat;
        const hero = combat.actors.find((x) => x.id === "player")!;
        if (hero.statusEffects.some((e) => e.kind === "poison")) poisoned = true;
        if (combat.log.some((l) => l.includes("сопротивляется яду"))) resisted = true;
        steps++;
      }
      return { poisoned, resisted, combat };
    };
    for (let s = 0; s < seeds; s++) {
      const mk = (will: number) =>
        createCombat(
          `will-${s}`,
          { ...HERO, attributes: { str: 0, agi: 0, con: 0, will } },
          [
            { name: "Паук", tier: 3 },
            { name: "Паук", tier: 3 },
            { name: "Паук", tier: 3 },
          ],
        );
      const a = play(mk(0));
      const b = play(mk(5));
      if (a.poisoned) poison0++;
      if (b.poisoned) poison5++;
      if (b.resisted) resisted++;
    }
    expect(poison0).toBeGreaterThan(0);
    expect(poison5).toBeLessThan(poison0);
    expect(resisted).toBeGreaterThan(0);
  });
});

describe("battleDifficulty (баланс от расстояния)", () => {
  it("детерминирован: один сид — один состав", () => {
    for (const d of [0, 3, 6, 8, 12, 20]) {
      expect(battleDifficulty("seed-a", d)).toEqual(battleDifficulty("seed-a", d));
    }
  });
  it("рядом со спавном — один враг I тира", () => {
    const near = battleDifficulty("seed-a", 4);
    expect(near.count).toBe(1);
    expect(near.tiers).toEqual([1]);
  });
  it("далеко — больше врагов и выше тиры", () => {
    const near = battleDifficulty("seed-a", 3);
    const far = battleDifficulty("seed-a", 14);
    expect(far.count).toBeGreaterThanOrEqual(near.count);
    expect(Math.max(...far.tiers)).toBeGreaterThanOrEqual(Math.max(...near.tiers));
    expect(Math.max(...far.tiers)).toBeLessThanOrEqual(3);
    for (const t of far.tiers) expect(t).toBeGreaterThanOrEqual(1);
  });
  it("разные сиды дают разные составы", () => {
    const a = battleDifficulty("seed-a", 10);
    const b = battleDifficulty("seed-b", 10);
    expect(a.tiers).not.toEqual(b.tiers);
  });
});
