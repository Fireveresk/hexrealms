/**
 * Контент клиента (issue 3): активная тема из реестра паков.
 * packId — через VITE_CONTENT_PACK; дефолт — "classic" (бывший хардкод).
 */
import { createDefaultRegistry, DEFAULT_PACK_ID, type ThemePack } from "@hexrealms/game-content";

const registry = createDefaultRegistry();
const packId: string =
  (import.meta.env.VITE_CONTENT_PACK as string | undefined) ?? DEFAULT_PACK_ID;

export const theme: ThemePack = registry.getTheme(packId);
