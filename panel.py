#!/usr/bin/env python3
"""Control panel for the Minecraft bot: live log, status and commands.

    ./panel.py              interactive panel
    ./panel.py -c "status"  send one command and print the reply
    ./panel.py --demo       made-up data, to admire the design
"""
import argparse
import curses
import difflib
import fcntl
import json
import math
import os
import random
import shutil
import socket
import subprocess
import sys
import textwrap
import threading
import time
import webbrowser
from collections import deque
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SOCKET = ROOT / "control.sock"
LOG = ROOT / "bot.log"
HISTORY = ROOT / "progress.csv"
CHEST = 27 * 64  # items in a full chest
SIDE = 40        # width of the right column

TAGLINES = [
    "you are not playing. you are supervising.",
    "touching stone, not grass",
    "middle management simulator",
    "it's not cheating, it's delegation",
    "the grind never sleeps. it digs a hole and waits.",
    "zero clicks per minute",
    "your ancestors mined by hand for this",
    "creepers hate this one weird bot",
]

HELP = [
    "start               launch the bot            shutdown       leave the server and stop",
    "status              what it is doing          inv            inventory",
    "stop                stand still               go             resume its own plan",
    "get <item> [n]      e.g. get raw_iron 5       drop <item>    throw items out",
    "come <player>       walk to a player          follow <player>",
    "goto <x> <y> <z>    walk to coordinates       goto home      walk to the home bed",
    "deposit             take loot to the home chest",
    "home                save the nearest bed      say <text>     write to the game chat",
    "watch               the real Minecraft through its eyes",
    "watch browser       a simple picture          watch outside  same, from next to the bot",
    "/<command>          any server command as the bot's player: /tp, /give, /time set day",
    "help                this list                 exit           close the panel, bot keeps playing",
    "PgUp/PgDn scroll the log, Up/Down recall commands",
]


def request(cmd, timeout=5):
    """Send one command to the bot and return its JSON answer."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(timeout)
        s.connect(str(SOCKET))
        s.sendall(json.dumps({"cmd": cmd}).encode() + b"\n")
        with s.makefile(encoding="utf-8") as f:
            return json.loads(f.readline())


def running():
    try:
        request(":status", 2)
        return True
    except (OSError, ValueError):
        return False


def start_bot():
    if running():
        return "the bot is already running"
    if not (ROOT / ".env").exists():
        return "create .env first: cp .env.example .env"
    # A separate session, so the bot survives closing the panel
    with LOG.open("a") as out:
        subprocess.Popen([str(ROOT / "play.sh")], cwd=ROOT, stdin=subprocess.DEVNULL,
                         stdout=out, stderr=out, start_new_session=True)
    return "starting, this takes a few seconds"


def open_viewer(url):
    """Prefer a Chromium-based browser: privacy-focused ones often disable WebGL."""
    if not os.environ.get("BROWSER"):
        for name in ("brave", "brave-browser", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable"):
            path = shutil.which(name)
            if path:
                subprocess.Popen([path, f"--app={url}"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL, start_new_session=True)
                return
    webbrowser.open(url)


def camera_open():
    """camera.py holds a lock while its window is open."""
    try:
        with (ROOT / "camera/lock").open() as f:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return False
    except FileNotFoundError:
        return False
    except OSError:
        return True


def open_camera():
    if camera_open():
        return "the window is already open"
    if not running():
        return "the bot is not running, type: start"
    with (ROOT / "camera.log").open("w") as out:
        process = subprocess.Popen([sys.executable, str(ROOT / "camera.py")], cwd=ROOT, stdin=subprocess.DEVNULL,
                                   stdout=out, stderr=out, start_new_session=True)
    try:
        process.wait(3)
        return (ROOT / "camera.log").read_text().strip() or "the window did not open"
    except subprocess.TimeoutExpired:
        return "opening Minecraft. The first time it downloads the game, progress is in camera.log"


COMMANDS = ("start shutdown status inv stop go get drop come follow goto deposit home say watch help exit").split()


def execute(cmd):
    cmd = cmd.lstrip("!")
    # A slash out of habit. /stop especially: for an operator it would shut down the whole server
    if cmd.startswith("/") and cmd[1:].split(" ")[0].lower() in set(COMMANDS) - {"say", "help", "home"}:
        cmd = cmd[1:]
    word = cmd.split(" ")[0].lower()
    if word not in COMMANDS and not cmd.startswith("/"):
        close = difflib.get_close_matches(word, COMMANDS, 1)
        return f"unknown command, did you mean: {close[0]}" if close else "unknown command, type: help"
    if cmd == "start":
        return start_bot()
    if cmd == "watch":
        return open_camera()
    if cmd == "watch browser":
        cmd = "watch"
    try:
        answer = request(cmd)
        if answer.get("url"):
            open_viewer(answer["url"])
        return answer.get("reply", "")
    except (OSError, ValueError):
        return "the bot is not running, type: start"


def clean(text):
    """Drop control characters: server messages must not affect the terminal."""
    return "".join(c if c.isprintable() else " " for c in text)


def braille(values, width, height, top):
    """Plot values as a line of braille dots, 2x4 dots per character."""
    grid = [[0] * width for _ in range(height)]
    bits = ((0x01, 0x02, 0x04, 0x40), (0x08, 0x10, 0x20, 0x80))
    cols, rows = width * 2, height * 4
    previous = None
    for x in range(cols):
        # The last value of each bucket, so the right edge is always "now"
        value = values[min(len(values) - 1, math.ceil((x + 1) * len(values) / cols) - 1)]
        y = rows - 1 - round(value / top * (rows - 1))
        for yy in range(min(y, previous if previous is not None else y), max(y, previous if previous is not None else y) + 1):
            grid[yy // 4][x // 2] |= bits[x % 2][yy % 4]
        previous = y
    return ["".join(chr(0x2800 + c) for c in row) for row in grid]


def span(seconds):
    if seconds < 5400:
        return f"{max(1, round(seconds / 60))}m"
    return f"{seconds / 3600:.0f}h"


def read_history():
    """Rows of (time, diamonds, iron, deaths) for the last 24 hours."""
    rows = []
    try:
        for line in HISTORY.read_text().splitlines()[-1440:]:
            try:
                t, d, i, dead = map(int, line.split(","))
            except ValueError:
                continue
            if t > time.time() - 86400:
                rows.append((t, d, i, dead))
    except OSError:
        pass
    return rows


def demo_data():
    rng = random.Random(7)
    now = int(time.time())
    rows, d, i = [], 0, 0
    for m in range(360):
        i += rng.choice((0, 0, 0, 1, 2)) if m > 25 else 0
        d += rng.choice((1, 2, 3)) if m > 90 and rng.random() < 0.07 else 0
        if m == 210:
            i, d = i - 24, d - 3
        rows.append((now - (360 - m) * 60, d, i, 4 + (m >= 210)))
    names = ["Wooden pickaxe", "Stone pickaxe", "Furnace", "Iron pickaxe", "Iron chestplate",
             "First diamond", "Loot in the chest", "Chest is full"]
    status = {"online": True, "name": "Steve_Helper", "task": "mining ore", "health": 17, "food": 14,
              "pos": [128, -53, -340], "time": 4200, "diamond": 6, "iron": 19,
              "stored": {"deaths": 5, "diamond": d - 6, "iron": i - 19},
              "road": [[n, k < 7] for k, n in enumerate(names)]}
    log = ["joined as Steve_Helper, version 26.1", "→ iron pickaxe", "descending, level 24 → 16",
           "mining iron_ore (2/3)", "crafted iron_pickaxe", "→ threat: creeper", "fleeing from creeper",
           "died at (90, 14, -301), death #5: the vibes were off", "→ returning for my items",
           "→ taking loot to the chest", "stored in chest: raw_iron ×32", "stored in chest: diamond ×10",
           "→ mining ore", "tunnelling at level -53", "mining deepslate_diamond_ore | diamond 4, raw_iron 19",
           "<Alex> are you a bot?", "mining deepslate_diamond_ore | diamond 5, raw_iron 19"]
    return status, rows, [f"[{12 + k // 9:02}:{(k * 7) % 60:02}:{(k * 13) % 60:02}] {x}" for k, x in enumerate(log)]


class Panel:
    def __init__(self, screen, demo=False):
        self.screen = screen
        self.demo = demo
        self.lines = deque(maxlen=5000)
        self.status = None
        self.rows = []
        self.input = ""
        self.history = []
        self.recall = 0
        self.scroll = 0
        self.alive = True

    def add(self, text, kind="log"):
        self.lines.append((clean(text), kind))
        if self.scroll:
            self.scroll += 1  # keep the view still while reading back

    def tail(self):
        """Follow bot.log, including when it is recreated."""
        pos = None
        rest = b""
        while self.alive:
            try:
                size = LOG.stat().st_size
                if pos is None:
                    pos = max(0, size - 30000)
                elif size < pos:
                    pos, rest = 0, b""
                if size > pos:
                    with LOG.open("rb") as f:
                        f.seek(pos)
                        data = f.read()
                    pos += len(data)
                    *full, rest = (rest + data).split(b"\n")
                    for line in full:
                        self.add(line.decode("utf-8", "replace"))
            except FileNotFoundError:
                pos = 0
            time.sleep(0.3)

    def poll(self):
        while self.alive:
            try:
                self.status = request(":status", 3).get("status")
            except (OSError, ValueError):
                self.status = None
            self.rows = read_history()
            time.sleep(1)

    def submit(self):
        cmd, self.input = self.input.strip(), ""
        if not cmd:
            return
        self.history.append(cmd)
        self.recall = len(self.history)
        self.scroll = 0
        self.add(f"> {cmd}", "cmd")
        if cmd in ("exit", "quit"):
            self.alive = False
        elif self.demo and cmd != "help":
            self.add("  this is a demo, nobody is listening", "reply")
        elif cmd == "help":
            for line in HELP:
                self.add("  " + line, "reply")
        else:
            threading.Thread(target=lambda: self.add("  " + execute(cmd), "reply"), daemon=True).start()

    def key(self, ch):
        page = max(1, self.screen.getmaxyx()[0] - 6)
        if ch in ("\n", "\r", curses.KEY_ENTER):
            self.submit()
        elif ch in ("\x7f", "\b", curses.KEY_BACKSPACE):
            self.input = self.input[:-1]
        elif ch == "\x15":  # Ctrl+U
            self.input = ""
        elif ch == curses.KEY_PPAGE:
            self.scroll = min(max(0, len(self.lines) - page), self.scroll + page)
        elif ch == curses.KEY_NPAGE:
            self.scroll = max(0, self.scroll - page)
        elif ch in (curses.KEY_UP, curses.KEY_DOWN) and self.history:
            step = -1 if ch == curses.KEY_UP else 1
            self.recall = max(0, min(len(self.history), self.recall + step))
            self.input = self.history[self.recall] if self.recall < len(self.history) else ""
        elif isinstance(ch, str) and ch.isprintable():
            self.input += ch

    # ---- drawing ----
    def color(self, text, kind):
        c = self.c
        if kind == "cmd":
            return c["accent"] | curses.A_BOLD
        if kind == "reply":
            return c["accent"]
        body = text[11:] if text.startswith("[") else text
        if body.startswith(("died", "failed", "error", "kicked", "disconnected", "fleeing", "→ threat", "→ drowning")):
            return c["bad"]
        if body.startswith(("crafted", "stored", "chest:", "placed", "joined")):
            return c["good"]
        if body.startswith("→"):
            return curses.A_BOLD
        if body.startswith(("server:", "<")):
            return c["warn"]
        if body.startswith("panel>"):
            return c["dim"]
        return curses.A_NORMAL

    def put(self, y, x, text, attr=0, width=None):
        h, w = self.screen.getmaxyx()
        room = min(w - x - 1, width if width is not None else w)
        if 0 <= y < h and room > 0:
            self.screen.addnstr(y, x, text, room, attr)

    def box(self, y, x, h, w, title):
        c = self.c["frame"]
        self.put(y, x, "╭" + "─" * (w - 2) + "╮", c)
        for i in range(1, h - 1):
            self.put(y + i, x, "│", c)
            self.put(y + i, x + w - 1, "│", c)
        self.put(y + h - 1, x, "╰" + "─" * (w - 2) + "╯", c)
        self.put(y, x + 2, f" {title} ", curses.A_BOLD, w - 4)

    def bar(self, y, x, width, part, attr):
        part = max(0.0, min(1.0, part))
        fill = round(part * width)
        if part > 0:
            fill = max(1, fill)
        self.put(y, x, "━" * fill, attr)
        self.put(y, x + fill, "─" * (width - fill), self.c["frame"])

    def draw_title(self, w):
        s = self.status
        if self.demo:
            state, attr = "◆ DEMO DATA", self.c["warn"]
        elif s is None:
            state, attr = "○ OFFLINE, type: start", self.c["bad"]
        elif not s["online"]:
            state, attr = "◌ CONNECTING", self.c["warn"]
        else:
            state, attr = "● LIVE", self.c["good"]
        self.put(0, 1, "▞▚ VIBEGAMING", self.c["accent"] | curses.A_BOLD)
        tag = TAGLINES[int(time.time() // 15) % len(TAGLINES)]
        if w > 44 + len(tag):
            self.put(0, 17, tag, self.c["dim"])
        self.put(0, max(16, w - len(state) - 2), state, attr | curses.A_BOLD)

    def draw_log(self, y, x, h, w):
        self.box(y, x, h, w, f"Log, scrolled back {self.scroll}" if self.scroll else "Log")
        rows, width = h - 2, w - 4
        lines = list(self.lines)
        end = len(lines) - self.scroll
        view = []
        for text, kind in lines[max(0, end - rows):end]:
            color = self.color(text, kind)
            view += [(part, color) for part in textwrap.wrap(
                text, width, subsequent_indent="    ", drop_whitespace=False, replace_whitespace=False) or [""]]
        for i, (text, color) in enumerate(view[-rows:]):
            self.put(y + 1 + i, x + 2, text, color, width)

    def draw_bot(self, y, x):
        s = self.status
        self.box(y, x, 7, SIDE, clean(s["name"]) if s and s["online"] else "Bot")
        if not s or not s["online"]:
            self.put(y + 2, x + 2, "Nobody is grinding right now.")
            self.put(y + 3, x + 2, "This is your fault.", self.c["dim"])
            return
        self.put(y + 1, x + 2, clean(s["task"]), curses.A_BOLD, SIDE - 4)
        for row, name, value in ((2, "Health", s["health"]), (3, "Food", s["food"])):
            low = value <= 8
            self.put(y + row, x + 2, name)
            self.bar(y + row, x + 9, 20, value / 20, self.c["bad" if low else "good"])
            self.put(y + row, x + 30, f"{value}/20" + (" !" if low else ""))
        t = s["time"]
        clock = f"{(t // 1000 + 6) % 24:02}:{t % 1000 * 60 // 1000:02}"
        self.put(y + 4, x + 2, "At     {} {} {}".format(*s["pos"]))
        self.put(y + 5, x + 2, f"Time   {clock} {'night' if 12600 < t < 23400 else 'day'}")
        self.put(y + 5, x + 24, f"Deaths {s['stored']['deaths']}")

    def draw_road(self, y, x):
        road = self.status["road"]
        done = sum(ok for _, ok in road)
        self.box(y, x, len(road) + 2, SIDE, f"Road to riches {done}/{len(road)}")
        current = next((i for i, (_, ok) in enumerate(road) if not ok), None)
        for i, (name, ok) in enumerate(road):
            mark, attr = ("✓", self.c["good"]) if ok else ("▸", self.c["accent"]) if i == current else ("·", self.c["dim"])
            self.put(y + 1 + i, x + 2, mark, attr | curses.A_BOLD)
            self.put(y + 1 + i, x + 4, name, curses.A_BOLD if i == current else 0 if ok else self.c["dim"])

    def draw_road_short(self, y, x):
        """One-line version for low windows, so that the charts still fit."""
        road = self.status["road"]
        done = sum(ok for _, ok in road)
        self.box(y, x, 3, SIDE, f"Road to riches {done}/{len(road)}")
        self.bar(y + 1, x + 2, 14, done / len(road), self.c["good"])
        self.put(y + 1, x + 18, "▸ " + next((n for n, ok in road if not ok), "Rich"), curses.A_BOLD, SIDE - 20)

    def draw_chest(self, y, x):
        s = self.status["stored"]
        total = s["diamond"] + s["iron"]
        self.box(y, x, 4, SIDE, "Chest")
        self.bar(y + 1, x + 2, 28, total / CHEST, self.c["good"])
        self.put(y + 1, x + 31, f"{total / CHEST:.1%}")
        self.put(y + 2, x + 2, f"{total} of {CHEST} items" if total else "empty, like my schedule")

    def draw_chart(self, y, x, h, title, column, attr):
        """One measure per chart: diamonds and iron differ too much to share an axis."""
        values = [r[column] for r in self.rows]
        self.box(y, x, h, SIDE, title)
        if len(values) < 2:
            self.put(y + h // 2, x + 2, "The chart starts in a couple of minutes", self.c["dim"], SIDE - 4)
            return
        top = max(4, max(values))
        self.put(y, x + SIDE - len(str(values[-1])) - 8, f" now {values[-1]} ", curses.A_BOLD)
        plot = braille(values, SIDE - 9, h - 3, top)
        for i, line in enumerate(plot):
            label = str(top) if i == 0 else "0" if i == len(plot) - 1 else ""
            self.put(y + 1 + i, x + 1, label.rjust(4), self.c["dim"])
            self.put(y + 1 + i, x + 6, line, attr)
        self.put(y + h - 2, x + 6, f"{span(self.rows[-1][0] - self.rows[0][0])} ago", self.c["dim"])
        self.put(y + h - 2, x + SIDE - 5, "now", self.c["dim"])

    def draw(self):
        h, w = self.screen.getmaxyx()
        self.screen.erase()
        if h < 8 or w < 30:
            self.put(0, 0, "make me bigger")
            self.screen.refresh()
            return
        self.draw_title(w)
        wide = w >= SIDE + 50 and h >= 20
        body = h - 3
        online = bool(self.status and self.status["online"])
        self.draw_log(1, 0, body, w - SIDE - 1 if wide else w - 1)
        if wide:
            x, y, left = w - SIDE - 1, 1, body
            self.draw_bot(y, x)
            y, left = y + 7, left - 7
            road = (10, self.draw_road) if left >= 26 else (3, self.draw_road_short)
            blocks = [road, (4, self.draw_chest)] if online else []
            for size, block in blocks:
                if left >= size:
                    block(y, x)
                    y, left = y + size, left - size
            if left >= 12:
                size = min(9, left // 2)
                self.draw_chart(y, x, size, "Diamonds", 1, self.c["diamond"])
                self.draw_chart(y + size, x, size, "Iron", 2, self.c["iron"])
        elif online:
            s = self.status
            line = f" {s['task']} | HP {s['health']} Food {s['food']} | Diamonds {s['diamond']} Iron {s['iron']} "
            self.put(body, 2, clean(line), curses.A_BOLD, w - 6)
        self.put(h - 2, 1, "help  commands    PgUp/PgDn  scroll    exit  close, the bot keeps grinding", self.c["dim"])
        self.put(h - 1, 1, "❯", self.c["accent"] | curses.A_BOLD)
        shown = self.input[-(w - 6):]
        self.put(h - 1, 3, shown)
        self.screen.move(h - 1, min(w - 1, 3 + len(shown)))
        self.screen.refresh()

    def run(self):
        curses.use_default_colors()
        rich = curses.COLORS >= 256
        palette = {  # name: (256-color, fallback)
            "bad": (203, curses.COLOR_RED), "good": (71, curses.COLOR_GREEN), "warn": (179, curses.COLOR_YELLOW),
            "accent": (80, curses.COLOR_CYAN), "frame": (240, curses.COLOR_WHITE), "dim": (245, curses.COLOR_WHITE),
            "diamond": (68, curses.COLOR_BLUE), "iron": (166, curses.COLOR_YELLOW),
        }
        self.c = {}
        for i, (name, (full, basic)) in enumerate(palette.items(), 1):
            curses.init_pair(i, full if rich else basic, -1)
            self.c[name] = curses.color_pair(i)
        self.screen.timeout(150)
        if self.demo:
            self.status, self.rows, log = demo_data()
            for line in log:
                self.add(line)
        else:
            for job in (self.tail, self.poll):
                threading.Thread(target=job, daemon=True).start()
        while self.alive:
            try:
                self.draw()
            except curses.error:
                pass  # the window was resized mid-draw
            try:
                self.key(self.screen.get_wch())
            except curses.error:
                pass  # no key pressed


def main():
    parser = argparse.ArgumentParser(description="Minecraft bot control panel")
    parser.add_argument("-c", "--command", help="send one command and exit")
    parser.add_argument("--demo", action="store_true", help="show the panel with made-up data")
    args = parser.parse_args()
    if args.command:
        print(clean(execute(args.command.strip())))
        return
    if not sys.stdout.isatty():
        sys.exit("the panel needs a terminal; use -c for single commands")
    try:
        curses.wrapper(lambda screen: Panel(screen, args.demo).run())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
