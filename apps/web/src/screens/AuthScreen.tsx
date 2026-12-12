/**
 * Экран входа/регистрации (issue #7): простая форма поверх own-auth
 * сервера (POST /v1/auth/register|login). Без токена игра не стартует.
 */
import { useState } from "react";
import { gameStore, useGameStore } from "../game/store.js";

export function AuthScreen() {
  const { error } = useGameStore();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const busy = false;

  const submit = () => {
    if (!email || !password) return;
    void (mode === "login"
      ? gameStore.login(email, password)
      : gameStore.register(email, password, name || undefined));
  };

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6" data-testid="auth-screen">
      <h1 className="text-2xl font-bold tracking-wide text-amber-300">HEXREALMS</h1>
      <p className="text-sm text-slate-400">{mode === "login" ? "Вход в аккаунт" : "Регистрация — пара полей, без подтверждений"}</p>

      <div className="flex w-full max-w-xs flex-col gap-3">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="email"
          autoComplete="email"
          className="rounded bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
          data-testid="auth-email"
        />
        {mode === "register" && (
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="имя героя (необязательно)"
            autoComplete="nickname"
            maxLength={16}
            className="rounded bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
            data-testid="auth-name"
          />
        )}
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="пароль"
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          className="rounded bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600"
          data-testid="auth-password"
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
        />
        <button
          type="button"
          disabled={busy || !email || !password}
          onClick={submit}
          className="rounded bg-amber-500/90 px-3 py-2 text-sm font-semibold text-slate-950 active:bg-amber-400 disabled:opacity-50"
          data-testid="auth-submit"
        >
          {mode === "login" ? "Войти" : "Зарегистрироваться"}
        </button>
        <button
          type="button"
          onClick={() => setMode(mode === "login" ? "register" : "login")}
          className="text-xs text-slate-400 underline"
          data-testid="auth-toggle"
        >
          {mode === "login" ? "Нет аккаунта? Зарегистрироваться" : "Есть аккаунт? Войти"}
        </button>
        {error && (
          <p className="text-xs text-rose-300" data-testid="auth-error">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
