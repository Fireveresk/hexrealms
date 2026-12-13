/**
 * Клиентское игровое состояние (issue 17): внешний стор поверх API.
 * React читает через useSyncExternalStore; эффекты (WS, обновления) —
 * в экшенах стора. Фабрика createGameStore принимает api/storage для тестов.
 */
import { useSyncExternalStore } from "react";
import type { CombatView, DomainEvent, WorldView } from "@hexrealms/game-contracts";
import type { CombatEffect } from "@hexrealms/game-domain";
import { api as defaultApi, getSavedPlayerName, getSavedWorldId, getToken, savePlayerName, saveWorldId, setToken, type GameApi, type LeaderboardEntry, type WorldSummary } from "../api/client.js";

export type Screen = "map" | "battle" | "hero" | "auth" | "menu" | "worlds" | "arena" | "leaderboard";

export interface GameState {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  worldId: string | null;
  view: WorldView | null;
  combat: CombatView | null;
  screen: Screen;
  connected: boolean;
  /** Активный забег данжа (issue 15): из события DungeonEntered. */
  dungeonRunId: string | null;
  /** Игрок внутри данжа (для кнопки портала). После reload не восстанавливается. */
  inDungeon: boolean;
  /** Награды последнего боя (issue 19): из CombatActionResolved с rewards. */
  lastCombatRewards: { gold: number; experience: number } | null;
  /** Штраф за смерть (issue #24): из CombatActionResolved с deathPenalty. */
  lastDeathPenalty: { gold: number; experience: number } | null;
  /**
   * Эффекты последнего действия боя (GH #1): источник → цель, урон, убийства.
   * Ключ logLength — чтобы экран боя отличал новое действие от уже
   * проигранного и перезапускал анимации.
   */
  combatFx: { combatId: string; logLength: number; effects: CombatEffect[] } | null;
  /** Список миров игрока для экрана выбора (issue #7); null — не загружен. */
  worlds: WorldSummary[] | null;
  /** Заметка на экране меню (режимы в разработке). */
  notice: string | null;
  /** PvP-арена (issue #8): подбор соперника, статус очереди. */
  arena: { status: "idle" | "queued" | "matched"; opponent: string | null };
  /** Открытая таблица лидеров (issue #17); null — не загружена. */
  leaderboard: LeaderboardEntry[] | null;
  /** Исход последнего PvP-поединка (issue #17): дельта рейтинга в бою. */
  lastPvpResult: {
    winnerPlayerId: string;
    loserPlayerId: string;
    winnerRating: number;
    loserRating: number;
  } | null;
  /** Отображаемое имя игрока (issue #19); null — до входа/регистрации. */
  playerName: string | null;
}

const initialState: GameState = {
  status: "idle",
  error: null,
  worldId: null,
  view: null,
  combat: null,
  screen: "map",
  connected: false,
  dungeonRunId: null,
  inDungeon: false,
  lastCombatRewards: null,
  lastDeathPenalty: null,
  combatFx: null,
  worlds: null,
  notice: null,
  arena: { status: "idle", opponent: null },
  leaderboard: null,
  lastPvpResult: null,
  playerName: null,
};

export interface StoreDeps {
  api: GameApi;
}

export function createGameStore({ api }: StoreDeps) {
  let state: GameState = initialState;
  const listeners = new Set<() => void>();
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  // Issue #17: init не идемпотентен при повторном входе (StrictMode гонит
  // effect дважды: dispose сбрасывает status → второй init создавал второй
  // мир, а события арены уходили в первый). В полёте — только один init.
  let initInFlight: Promise<void> | null = null;

  function set(patch: Partial<GameState>): void {
    state = { ...state, ...patch };
    for (const l of listeners) l();
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /** Применить проекцию мира: снапшот + производные поля (данж). */
  function applyView(view: WorldView): void {
    set({
      view,
      // Состояние данжа — из серверной проекции: восстанавливается и после
      // reload (issue 15/17), и при любом событии, не только по WS-событиям.
      dungeonRunId: view.dungeonRunId,
      inDungeon: view.dungeonRunId !== null,
    });
  }

  async function refreshView(): Promise<void> {
    if (!state.worldId) return;
    applyView(await api.getView(state.worldId));
  }

  async function refreshCombat(combatId: string): Promise<void> {
    const combat = await api.getCombat(combatId);
    set({ combat });
  }

  /** Подписка на доменные события мира; reconnect с откатом на polling. */
  function connectEvents(): void {
    if (!state.worldId) return;
    if (ws) ws.close();
    const socket = new WebSocket(api.eventsUrl(state.worldId));
    ws = socket;
    socket.onopen = () => {
      if (ws === socket) set({ connected: true });
    };
    socket.onclose = () => {
      // Гвард гонки: close() старого сокета не должна обнулять новый.
      if (ws !== socket) return;
      set({ connected: false });
      ws = null;
      if (state.worldId && reconnectTimer === null) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectEvents();
        }, 2000);
      }
    };
    ws.onmessage = (msg) => {
      void handleServerEvent(JSON.parse(String(msg.data)) as DomainEvent);
    };
  }

  async function handleServerEvent(event: DomainEvent): Promise<void> {
    switch (event.type) {
      case "CombatStarted":
        await refreshCombat(event.combatId);
        set({ screen: "battle", lastCombatRewards: null, lastDeathPenalty: null, combatFx: null });
        break;
      case "CombatActionResolved":
        await refreshCombat(event.combatId);
        set({
          combatFx:
            event.effects && event.effects.length > 0
              ? { combatId: event.combatId, logLength: event.log.length, effects: event.effects }
              : null,
          ...(event.rewards ? { lastCombatRewards: event.rewards } : {}),
          ...(event.pvpResult ? { lastPvpResult: event.pvpResult } : {}),
          ...(event.deathPenalty ? { lastDeathPenalty: event.deathPenalty } : {}),
        });
        // Терминальная фаза: вернём игрока на карту с актуальными наградами.
        if (event.state === "victory" || event.state === "defeat" || event.state === "retreat") {
          await refreshView();
        }
        break;
      case "DungeonEntered":
        set({ dungeonRunId: event.dungeonRunId, inDungeon: true });
        await refreshView();
        break;
      case "DungeonExited":
        set({ dungeonRunId: null, inDungeon: false });
        await refreshView();
        break;
      case "ItemUsed":
        await refreshCombat(event.combatId);
        await refreshView();
        break;
      case "ArenaMatched":
        // Issue #8: queued — ждём пару; иначе пара найдена (CombatStarted
        // откроет бой) или поиск отменён/завершён без пары.
        if (event.queued) {
          set({ arena: { status: "queued", opponent: null } });
        } else if (event.opponentName) {
          set({ arena: { status: "matched", opponent: event.opponentName } });
        } else {
          set({ arena: { status: "idle", opponent: null } });
        }
        break;
      case "QuestProgressed":
        // Кампания (issue #12): трекер в HUD обновится со свежей проекцией.
        await refreshView();
        break;
      case "QuestCompleted":
        set({
          notice: `Задание выполнено: +${event.reward.gold} золота, +${event.reward.experience} опыта`,
        });
        await refreshView();
        break;
      case "CampaignCompleted":
        set({
          notice: `Кампания пройдена! +${event.reward.gold} золота, +${event.reward.experience} опыта`,
        });
        await refreshView();
        break;
      default:
        await refreshView();
        break;
    }
  }

  return {
    subscribe,
    getSnapshot(): GameState {
      return state;
    },

    /** Создать мир или возобновить сохранённый (критерий resume). */
    async init(): Promise<void> {
      if (state.status === "loading" || state.status === "ready") return;
      // Issue #17: повторный вход в полёте первого (StrictMode гонит effect
      // дважды: dispose сбрасывает состояние между заходами) — тот же промис,
      // а не второй мир. Но если dispose успел сбросить состояние — вход
      // повторяем: мир уже сохранён, это просто resume.
      if (initInFlight) {
        await initInFlight;
        if (state.status === "idle") return this.init();
        return;
      }
      initInFlight = this.doInit().finally(() => {
        initInFlight = null;
      });
      // Issue #19: имя восстанавливаем рядом с токеном, без лишнего запроса.
      if (!state.playerName) set({ playerName: getSavedPlayerName() });
      return initInFlight;
    },

    async doInit(): Promise<void> {
      // Без токена — на экран входа/регистрации (issue #7).
      if (!getToken()) {
        set({ status: "ready", screen: "auth", error: null });
        return;
      }
      set({ status: "loading", error: null });
      try {
        const saved = getSavedWorldId();
        if (saved) {
          try {
            applyView(await api.getView(saved));
            set({ status: "ready", worldId: saved });
            connectEvents();
            return;
          } catch {
            saveWorldId(null); // мир протух — создадим новый
          }
        }
        const seed = `web-${Math.random().toString(36).slice(2, 10)}`;
        const { worldId } = await api.createWorld(seed, "small");
        saveWorldId(worldId);
        applyView(await api.getView(worldId));
        set({ status: "ready", worldId });
        connectEvents();
      } catch (err) {
        set({ status: "error", error: err instanceof Error ? err.message : String(err) });
      }
    },

    setScreen(screen: Screen): void {
      set({ screen });
    },

    /** Вход (issue #7): токен в storage, дальше — меню режимов. */
    async login(email: string, password: string): Promise<void> {
      try {
        const result = await api.login(email, password);
        setToken(result.token);
        const playerName = result.name ?? null;
        savePlayerName(playerName);
        set({ status: "ready", screen: "menu", error: null, notice: null, playerName });
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Регистрация (issue #7): серверный own-auth; имя — issue #19. */
    async register(email: string, password: string, name?: string): Promise<void> {
      try {
        const result = await api.register(email, password, name);
        setToken(result.token);
        const playerName = result.name ?? null;
        savePlayerName(playerName);
        set({ status: "ready", screen: "menu", error: null, notice: null, playerName });
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Выйти из аккаунта: сброс токена, сохранённого мира и подключения. */
    logout(): void {
      setToken(null);
      savePlayerName(null);
      saveWorldId(null);
      if (ws) {
        ws.close();
        ws = null;
      }
      set({
        status: "ready",
        screen: "auth",
        worldId: null,
        view: null,
        combat: null,
        worlds: null,
        dungeonRunId: null,
        inDungeon: false,
        error: null,
        notice: null,
        arena: { status: "idle", opponent: null },
        playerName: null,
      });
    },

    /** Показать меню режимов. */
    showMenu(): void {
      set({ screen: "menu", notice: null });
    },

    /** Обновить таблицу лидеров (issue #17) без смены экрана. */
    async refreshLeaderboard(): Promise<void> {
      try {
        set({ leaderboard: await api.getLeaderboard(), error: null });
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Открытая таблица лидеров (issue #17): грузим при входе на экран. */
    async openLeaderboard(): Promise<void> {
      set({ screen: "leaderboard" });
      await this.refreshLeaderboard();
    },

    /** Выбор режима: одиночный — к списку миров; сетевой — арена PvP;
     *  кампания (issue #12) — резюм существующей или новая цепочка заданий. */
    selectMode(mode: "single" | "network" | "campaign"): void {
      if (mode === "single") {
        void this.openWorlds();
        return;
      }
      if (mode === "network") {
        set({ screen: "arena", notice: null, error: null });
        return;
      }
      void this.startCampaign();
    },

    /** Кампания (issue #12): существующий мир кампании резюмится, иначе
     *  создаётся новый с детерминированной цепочкой заданий. */
    async startCampaign(): Promise<void> {
      set({ notice: null, error: null });
      try {
        const worlds = await api.listWorlds();
        const existing = worlds.find((w) => w.campaign === true);
        if (existing) {
          await this.selectWorld(existing.worldId);
          return;
        }
        const seed = `campaign-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const events = await api.command({
          type: "CreateWorld",
          seed,
          size: "small",
          campaign: true,
        });
        const created = events.find((e) => e.type === "WorldCreated");
        if (!created || !("worldId" in created)) {
          throw new Error("сервер не вернул WorldCreated для кампании");
        }
        await this.selectWorld(created.worldId);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Встать в очередь арены (issue #8); allowBot — сразу спарринг с ботом. */
    async joinArena(allowBot = false): Promise<void> {
      if (state.arena.status === "queued") return;
      // Лента событий арены привязана к миру: без мира (вход из меню)
      // создаём домашний мир автоматически — иначе события не придут.
      // createWorldFlow открывает карту — возвращаемся на арену.
      if (!state.worldId) {
        await this.createWorldFlow("small");
        set({ screen: "arena" });
      }
      set({
        arena: { status: allowBot ? "matched" : "queued", opponent: null },
        error: null,
      });
      try {
        const events = await api.command({
          type: "JoinArena",
          ...(allowBot ? { allowBot: true } : {}),
        });
        for (const e of events) await handleServerEvent(e);
      } catch (err) {
        set({
          arena: { status: "idle", opponent: null },
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    /** Покинуть очередь арены (issue #8). */
    async leaveArena(): Promise<void> {
      try {
        await api.command({ type: "LeaveArena" });
      } catch {
        // Очередь серверная: даже при сетевой ошибке сбрасываем локально.
      }
      set({ arena: { status: "idle", opponent: null } });
    },

    /** Загрузить список миров игрока и открыть экран выбора. */
    async openWorlds(): Promise<void> {
      try {
        const worlds = await api.listWorlds();
        set({ worlds, screen: "worlds", notice: null, error: null });
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Войти в мир: сохранить как текущий, подключить ленту событий. */
    async selectWorld(worldId: string): Promise<void> {
      try {
        applyView(await api.getView(worldId));
        saveWorldId(worldId);
        set({ worldId, status: "ready", screen: "map", error: null });
        connectEvents();
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Создать новый мир выбранного размера и сразу войти в него. */
    async createWorldFlow(size: "small" | "medium" | "large"): Promise<void> {
      try {
        const seed = `web-${Math.random().toString(36).slice(2, 10)}`;
        const { worldId } = await api.createWorld(seed, size);
        await this.selectWorld(worldId);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Продолжить сохранённый мир (кнопка «Продолжить» в меню). */
    async resumeSaved(): Promise<void> {
      const saved = getSavedWorldId();
      if (saved) await this.selectWorld(saved);
    },

    /** Публичная обработка доменного события (WS onmessage, fallback-polling). */
    async dispatchServerEvent(event: DomainEvent): Promise<void> {
      await handleServerEvent(event);
    },

    async moveTo(hex: { q: number; r: number }): Promise<void> {
      if (!state.worldId) return;
      try {
        const events = await api.command({ type: "MoveTo", worldId: state.worldId, to: hex });
        for (const e of events) await handleServerEvent(e);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    async attack(): Promise<void> {
      if (!state.combat) return;
      try {
        const events = await api.command({
          type: "SubmitCombatAction",
          combatId: state.combat.combatId,
          action: { kind: "attack" },
        });
        for (const e of events) await handleServerEvent(e);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    async retreat(): Promise<void> {
      if (!state.combat) return;
      try {
        const events = await api.command({
          type: "SubmitCombatAction",
          combatId: state.combat.combatId,
          action: { kind: "retreat" },
        });
        for (const e of events) await handleServerEvent(e);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Применить умение героя (issue 19; сервер отклонит, если перезарядка). */
    async useAbility(abilityId: string): Promise<void> {
      if (!state.combat) return;
      try {
        const events = await api.command({
          type: "SubmitCombatAction",
          combatId: state.combat.combatId,
          action: { kind: "ability", abilityId },
        });
        for (const e of events) await handleServerEvent(e);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Закрыть терминальный бой и вернуться на карту (issue 19). */
    closeCombat(): void {
      set({
        combat: null,
        screen: "map",
        lastCombatRewards: null,
        lastDeathPenalty: null,
        lastPvpResult: null,
        arena: { status: "idle", opponent: null },
      });
      // Issue #15: без перевывода проекции сцена не перерисовывается — на
      // гексе под курсором оставалось кольцо выбора («курсор прилипает»).
      void refreshView();
    },

    /** Разрешить событие на гексе, где стоит игрок (issue 18). */
    async resolveEvent(eventId: string): Promise<void> {
      if (!state.worldId) return;
      try {
        const events = await api.command({ type: "ResolveEvent", worldId: state.worldId, eventId });
        for (const e of events) await handleServerEvent(e);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Войти в данж (issue 15 на клиенте). */
    async enterDungeon(eventId: string): Promise<void> {
      if (!state.worldId) return;
      try {
        const events = await api.command({ type: "EnterDungeon", worldId: state.worldId, eventId });
        for (const e of events) await handleServerEvent(e);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Выйти из данжа через портал возврата. */
    async exitDungeon(): Promise<void> {
      if (!state.dungeonRunId) return;
      try {
        const events = await api.command({ type: "ExitDungeon", dungeonRunId: state.dungeonRunId });
        set({ dungeonRunId: null, inDungeon: false });
        for (const e of events) await handleServerEvent(e);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Выбрать усиление при левел-апе (issue 4). */
    async choosePerk(perkId: string): Promise<void> {
      if (!state.worldId) return;
      try {
        const events = await api.command({ type: "ChoosePerk", worldId: state.worldId, perkId });
        for (const e of events) await handleServerEvent(e);
        await refreshView();
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Повысить характеристику (issue #22): тратит свободное очко. */
    async raiseAttribute(attribute: "str" | "agi" | "con" | "will"): Promise<void> {
      if (!state.worldId) return;
      try {
        const events = await api.command({
          type: "RaiseAttribute",
          worldId: state.worldId,
          attribute,
        });
        for (const e of events) await handleServerEvent(e);
        await refreshView();
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Экипировать предмет (issue 5). */
    async equipItem(itemId: string): Promise<void> {
      if (!state.worldId) return;
      try {
        const events = await api.command({ type: "EquipItem", worldId: state.worldId, itemId });
        for (const e of events) await handleServerEvent(e);
        await refreshView();
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Снять экипированный предмет (правка приёмки MVP). */
    async unequipItem(itemId: string): Promise<void> {
      if (!state.worldId) return;
      try {
        const events = await api.command({ type: "UnequipItem", worldId: state.worldId, itemId });
        for (const e of events) await handleServerEvent(e);
        await refreshView();
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    /** Применить расходник (приёмка MVP): зелье в активном бою. */
    async useItem(itemId: string): Promise<void> {
      if (!state.worldId) return;
      try {
        const events = await api.command({ type: "UseItem", worldId: state.worldId, itemId });
        for (const e of events) await handleServerEvent(e);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    clearError(): void {
      set({ error: null });
    },

    /** Тестам: закрыть WS и сбросить состояние. */
    dispose(): void {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ws) {
        const w = ws;
        w.onclose = null;
        w.close();
        ws = null;
      }
      state = initialState;
      for (const l of listeners) l();
    },
  };
}

export type GameStore = ReturnType<typeof createGameStore>;

export const gameStore: GameStore = createGameStore({ api: defaultApi });

/**
 * Хук читает весь снапшот (стабильная ссылка между set) — компоненты
 * деструктурируют нужные поля. Селекторы с производными объектами нельзя:
 * getSnapshot обязан возвращать кешированное значение.
 */
export function useGameStore(): GameState {
  return useSyncExternalStore(gameStore.subscribe, gameStore.getSnapshot);
}
