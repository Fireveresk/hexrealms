/**
 * Рейтинговый PvP (issue #17): классический Elo.
 * Чистая функция — тестируется без сервера; серверные хранилища только
 * хранят и применяют результат.
 */

/** Стартовый рейтинг нового игрока. */
export const ELO_START = 1000;

/** Коэффициент чувствительности (стандартный K=32). */
export const ELO_K = 32;

export interface EloResult {
  winner: number;
  loser: number;
}

/**
 * Обновление рейтингов после поединка: победитель забирает у проигравшего
 * пропорционально разнице ожиданий. Равные рейтинги → ±16.
 */
export function eloUpdate(winnerRating: number, loserRating: number, k: number = ELO_K): EloResult {
  const expectedWinner = 1 / (1 + Math.pow(10, (loserRating - winnerRating) / 400));
  const expectedLoser = 1 - expectedWinner;
  return {
    winner: Math.round(winnerRating + k * (1 - expectedWinner)),
    loser: Math.round(loserRating + k * (0 - expectedLoser)),
  };
}
