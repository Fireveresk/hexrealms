# -*- coding: utf-8 -*-
"""
Генератор моделек врагов (issue #16): 5 пиксель-арт спрайтов 16x16
для типов из theme.enemyNames (Гоблин, Волк, Разбойник, Скелет, Гарпия).
Рисуются сетками символов; '.' — прозрачный. Скрипт одноразовый (assets
коммитятся в репо), держим в tools/ для перегенерации.
"""
from PIL import Image
import os

OUT = os.path.join(os.path.dirname(__file__), "..", "apps", "web", "public", "sprites", "classic")

# ---------------------------------------------------------------- Гоблин
GOBLIN = {
    ".": None,
    "o": (0, 0, 5, 255),          # обводка
    "g": (111, 160, 59, 255),     # кожа
    "G": (140, 190, 80, 255),     # светлая кожа
    "d": (49, 76, 32, 255),       # тень кожи
    "t": (94, 61, 38, 255),       # туника
    "T": (120, 82, 50, 255),      # свет туники
    "e": (255, 220, 60, 255),     # глаза
    "k": (180, 180, 190, 255),    # клинок
    "K": (230, 230, 240, 255),    # свет клинка
}
GOBLIN_GRID = [
    "................",
    "................",
    "..oo........oo..",
    ".oggo......oggo.",
    ".oeggo....oggeo.",
    "..oggggggggggo..",
    "..ogGGGGGGGGgo..",
    "..ogegegggegeo..",
    "...oggggggggo...",
    "..otTTttttTTto..",
    ".otTTttttttTTto.",
    ".ogttttttttttgo.",
    "..otttttttttto..",
    "..otttkttktto...",
    "...oooookoooo...",
    "................",
]

# ---------------------------------------------------------------- Волк
WOLF = {
    ".": None,
    "o": (10, 10, 16, 255),
    "w": (138, 143, 153, 255),    # шерсть
    "W": (170, 175, 185, 255),    # свет
    "d": (95, 100, 110, 255),     # тень/спина
    "e": (255, 90, 60, 255),      # глаза
    "n": (40, 40, 48, 255),       # нос
}
WOLF_GRID = [
    "................",
    "..........oo....",
    ".........owwo...",
    ".........oddo...",
    "........odddwo..",
    "..oo...odwwwwo..",
    ".owwoo.odwwweo..",
    ".owwwooowwwwoo..",
    ".odddwwwwwwdno..",
    "..odwwwwwwwwo...",
    "...owwwwwwwwo...",
    "..oWo.oWo.oWo...",
    "..oWo.oWo.oWo...",
    "..oo..oo..oo....",
    "................",
    "................",
]

# ---------------------------------------------------------------- Разбойник
BANDIT = {
    ".": None,
    "o": (0, 0, 5, 255),
    "h": (107, 74, 43, 255),      # капюшон
    "H": (133, 95, 58, 255),      # свет капюшона
    "f": (213, 130, 98, 255),     # лицо
    "m": (26, 11, 6, 255),        # тень лица/бандана
    "c": (74, 51, 31, 255),       # плащ
    "C": (94, 67, 42, 255),
    "k": (180, 180, 190, 255),
    "K": (230, 230, 240, 255),
}
BANDIT_GRID = [
    "................",
    ".....oooooo.....",
    "....ohHHHHHho...",
    "...oHHHHHHHHHo..",
    "...oHHHHHHHHHo..",
    "...oHmmmmmHHHo..",
    "...oHmfmmfmHHo..",
    "....ommmmmmmo...",
    "...ocCCCCCCCCo..",
    "..ocCCCCCCCCCo..",
    "..oCcCCCCCCcCo..",
    "..ofccCkcccco...",
    "...occckccco....",
    "....occkcco.....",
    ".....oo..oo.....",
    "................",
]

# ---------------------------------------------------------------- Скелет
SKELETON = {
    ".": None,
    "o": (0, 0, 5, 255),
    "b": (216, 211, 196, 255),    # кость
    "B": (238, 234, 220, 255),    # свет кости
    "x": (15, 15, 20, 255),       # пустые глазницы
    "r": (180, 175, 160, 255),    # рёбра-тень
}
SKELETON_GRID = [
    "................",
    ".....oooooo.....",
    "....oBBBBBBo....",
    "....oBbbbbbBo...",
    "....obxxxxxbo...",
    "....obxbxbxbo...",
    "....obbbbbbbo...",
    ".....obbbbbo....",
    "......orrrro....",
    ".....orrrrrro...",
    ".....ob.r.bo....",
    "....oBb.r.bBo...",
    "....obb.r.bbo...",
    ".....oo.b.oo....",
    "......oooo......",
    "................",
]

# ---------------------------------------------------------------- Гарпия
HARPY = {
    ".": None,
    "o": (0, 0, 5, 255),
    "f": (122, 90, 53, 255),      # перья
    "F": (148, 114, 70, 255),    # свет перьев
    "d": (90, 64, 36, 255),      # тень перьев
    "s": (213, 130, 98, 255),    # тело/лицо
    "e": (255, 220, 60, 255),
    "k": (226, 183, 120, 255),   # клюв/когти
}
HARPY_GRID = [
    ".oo..........oo.",
    ".offo......offo.",
    ".oFFFo....oFFFo.",
    ".oFFFFo..oFFFFo.",
    ".odFFFfofdFFFdo.",
    ".ofdFFfoofFFffo.",
    "..offfo..offfo..",
    "...ofo.ss.ofo...",
    "....osssssso....",
    "....oseeeseso...",
    "....ossskssso...",
    ".....osssso.....",
    "..okk.kk.k.kko..",
    "................",
    "................",
    "................",
]

SPRITES = [
    ("enemy-0.png", GOBLIN, GOBLIN_GRID, "Гоблин"),
    ("enemy-1.png", WOLF, WOLF_GRID, "Волк"),
    ("enemy-2.png", BANDIT, BANDIT_GRID, "Разбойник"),
    ("enemy-3.png", SKELETON, SKELETON_GRID, "Скелет"),
    ("enemy-4.png", HARPY, HARPY_GRID, "Гарпия"),
]


def render(palette, grid):
    assert len(grid) == 16, f"нужно 16 строк, получено {len(grid)}"
    im = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    for y, row in enumerate(grid):
        assert len(row) == 16, f"строка {y}: нужно 16 символов, получено {len(row)}: {row!r}"
        for x, ch in enumerate(row):
            color = palette[ch]
            if color is None:
                continue
            im.putpixel((x, y), color)
    return im


if __name__ == "__main__":
    for name, palette, grid, label in SPRITES:
        im = render(palette, grid)
        path = os.path.join(OUT, name)
        im.save(path)
        print(f"{name} — {label}")
    # контактный лист для визуальной проверки
    sheet = Image.new("RGBA", (16 * 6, 16), (40, 44, 52, 255))
    for i, (_, palette, grid, _) in enumerate(SPRITES):
        sheet.paste(render(palette, grid), (16 * i + 16, 0))
    sheet = sheet.resize((16 * 6 * 8, 16 * 8), Image.NEAREST)
    sheet.save(os.path.join(os.path.dirname(__file__), "enemies-preview.png"))
    print("enemies-preview.png")
