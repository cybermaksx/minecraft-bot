#!/usr/bin/env python3
"""Control panel for the Minecraft bot: live log, status and commands.

    ./panel.py              interactive panel
    ./panel.py -c "status"  send one command and print the reply
"""
import argparse
import curses
import json
import socket
import subprocess
import sys
import textwrap
import threading
import time
from collections import deque
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SOCKET = ROOT / "control.sock"
LOG = ROOT / "bot.log"

HELP = [
    "start               launch the bot            shutdown       leave the server and stop",
    "status              what it is doing          inv            inventory",
    "stop                stand still               go             resume its own plan",
    "get <item> [n]      e.g. get raw_iron 5       drop <item>    throw items out",
    "come <player>       walk to a player          follow <player>",
    "goto <x> <y> <z>    walk to coordinates       deposit        take loot to the home chest",
    "home                save the nearest bed      say <text>     write to the game chat",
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


def execute(cmd):
    if cmd == "start":
        return start_bot()
    try:
        return request(cmd).get("reply", "")
    except (OSError, ValueError):
        return "the bot is not running, type: start"


def clean(text):
    """Drop control characters: server messages must not affect the terminal."""
    return "".join(c if c.isprintable() else " " for c in text)


class Panel:
    def __init__(self, screen):
        self.screen = screen
        self.lines = deque(maxlen=5000)
        self.status = None
        self.input = ""
        self.history = []
        self.recall = 0
        self.scroll = 0
        self.busy = False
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
        elif cmd == "help":
            for line in HELP:
                self.add("  " + line, "reply")
        else:
            threading.Thread(target=lambda: self.add("  " + execute(cmd), "reply"), daemon=True).start()

    def key(self, ch):
        page = max(1, self.screen.getmaxyx()[0] - 4)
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

    def color(self, text, kind):
        if kind == "cmd":
            return curses.color_pair(3) | curses.A_BOLD
        if kind == "reply":
            return curses.color_pair(3)
        body = text[11:] if text.startswith("[") else text
        if body.startswith(("died", "failed", "error", "kicked", "threat", "disconnected", "fleeing")) or "→ threat" in body:
            return curses.color_pair(1)
        if body.startswith(("crafted", "stored", "chest:", "placed", "joined")):
            return curses.color_pair(2)
        if body.startswith("→"):
            return curses.A_BOLD
        if body.startswith(("server:", "<")):
            return curses.color_pair(4)
        return curses.A_NORMAL

    def header(self):
        s = self.status
        if s is None:
            return "OFFLINE  type: start"
        if not s["online"]:
            return "CONNECTING..."
        clock = (s["time"] // 1000 + 6) % 24
        x, y, z = s["pos"]
        return (f"{s['name']}  {s['task']}  |  HP {s['health']}/20  Food {s['food']}/20  |  "
                f"{x} {y} {z}  |  Diamonds {s['diamond']}  Iron {s['iron']}  |  {clock:02}:00")

    def draw(self):
        h, w = self.screen.getmaxyx()
        self.screen.erase()
        if h < 5 or w < 20:
            return
        head = clean(self.header())[:w - 2]
        self.screen.addstr(0, 0, f" {head}".ljust(w - 1), curses.A_REVERSE)
        rows = h - 3
        lines = list(self.lines)
        end = len(lines) - self.scroll
        view = []
        for text, kind in lines[max(0, end - rows):end]:
            color = self.color(text, kind)
            view += [(part, color) for part in textwrap.wrap(
                text, w - 1, subsequent_indent="    ", drop_whitespace=False, replace_whitespace=False) or [""]]
        for i, (text, color) in enumerate(view[-rows:]):
            self.screen.addnstr(1 + i, 0, text, w - 1, color)
        note = f" scrolled back {self.scroll}, PgDn to return " if self.scroll else " help for commands "
        self.screen.addstr(h - 2, 0, note.center(w - 1, "-")[:w - 1], curses.A_DIM)
        shown = self.input[-(w - 4):]
        self.screen.addstr(h - 1, 0, "> " + shown)
        self.screen.refresh()

    def run(self):
        curses.use_default_colors()
        for i, c in enumerate((curses.COLOR_RED, curses.COLOR_GREEN, curses.COLOR_CYAN, curses.COLOR_YELLOW), 1):
            curses.init_pair(i, c, -1)
        self.screen.timeout(150)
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
    args = parser.parse_args()
    if args.command:
        print(clean(execute(args.command.strip())))
        return
    if not sys.stdout.isatty():
        sys.exit("the panel needs a terminal; use -c for single commands")
    try:
        curses.wrapper(lambda screen: Panel(screen).run())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
