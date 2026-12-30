#!/usr/bin/env python3
"""Opens the real Minecraft as a screen for the bot.

The window connects to the bot on this computer (mirror.js), not to the server. The official
client is downloaded from Mojang into ./camera, or its files are taken from a launcher that is
already installed. The panel starts it with: watch. CAMERA_JAVA in .env chooses another Java.
"""
import fcntl
import glob
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HOME = ROOT / "camera"
SOCKET = ROOT / "control.sock"
MANIFEST = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json"
OBJECTS = "https://resources.download.minecraft.net"
LAUNCHERS = [Path.home() / p for p in (".local/share/PolyMC", ".local/share/PrismLauncher", ".minecraft",
                                       "Library/Application Support/minecraft")]
SYSTEM = "osx" if sys.platform == "darwin" else "linux"
OPTIONS = {
    "pauseOnLostFocus": "false",  # or the menu covers the picture as soon as you click another window
    "onboardAccessibility": "false", "skipMultiplayerWarning": "true", "joinedFirstServer": "true",
    "tutorialStep": "none", "narrator": "0", "renderDistance": "12", "gamma": "1.0",
}


def settings():
    result = {}
    try:
        for line in (ROOT / ".env").read_text().splitlines():
            key, sep, value = line.partition("=")
            if sep and not key.startswith("#"):
                result[key.strip()] = value.strip()
    except OSError:
        pass
    return result


def ask_bot():
    """Where the bot shows its world: port, version and name."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(5)
        try:
            s.connect(str(SOCKET))
            s.sendall(b'{"cmd":":mirror"}\n')
            with s.makefile(encoding="utf-8") as f:
                answer = json.loads(f.readline())
        except (OSError, ValueError):
            sys.exit("the bot is not running, start it first")
    if "mirror" not in answer:
        reply = answer.get("reply", "")
        # A bot started before the update answers with its list of commands
        sys.exit("restart the bot first: shutdown, then start" if reply.startswith("status |") else reply)
    return answer["mirror"]


def download(url):
    request = urllib.request.Request(url, headers={"User-Agent": "minecraft_vibegaming"})
    with urllib.request.urlopen(request, timeout=60) as r:
        return r.read()


def good(path, sha1):
    return path.is_file() and hashlib.sha1(path.read_bytes()).hexdigest() == sha1


def fetch(path, url, sha1, spare=()):
    """Get a file with a known checksum: keep it, copy it from a launcher or download it."""
    if good(path, sha1):
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    source = next((p for p in spare if good(p, sha1)), None)
    data = source.read_bytes() if source else download(url)
    if hashlib.sha1(data).hexdigest() != sha1:
        raise RuntimeError(f"wrong checksum: {url}")
    part = path.with_name(path.name + ".part")
    part.write_bytes(data)
    part.replace(path)


def inside(folder, name):
    path = (folder / name).resolve()
    if not path.is_relative_to(folder.resolve()):
        raise RuntimeError(f"bad path: {name}")
    return path


def allowed(library):
    result = "rules" not in library
    for rule in library.get("rules", []):
        system = rule.get("os", {})
        if system.get("name", SYSTEM) == SYSTEM and "arch" not in system:
            result = rule["action"] == "allow"
    return result


def prepare(version):
    """Make the client ready. Returns its description and the class path."""
    note = HOME / "versions" / f"{version}.json"
    if not note.exists():
        entry = next((v for v in json.loads(download(MANIFEST))["versions"] if v["id"] == version), None)
        if not entry:
            raise RuntimeError(f"Mojang does not know version {version}")
        fetch(note, entry["url"], entry["sha1"])
    game = json.loads(note.read_text())
    jobs, jars = [], []
    for lib in filter(allowed, game["libraries"]):
        file = lib.get("downloads", {}).get("artifact")
        if file:
            jars.append(inside(HOME / "libraries", file["path"]))
            jobs.append((jars[-1], file["url"], file["sha1"], [d / "libraries" / file["path"] for d in LAUNCHERS]))
    client = game["downloads"]["client"]
    jars.append(HOME / "versions" / f"{version}.jar")
    jobs.append((jars[-1], client["url"], client["sha1"],
                 [d / f"libraries/com/mojang/minecraft/{version}/minecraft-{version}-client.jar" for d in LAUNCHERS]))
    index = game["assetIndex"]
    index_file = HOME / "assets/indexes" / f"{index['id']}.json"
    fetch(index_file, index["url"], index["sha1"])
    for item in json.loads(index_file.read_text())["objects"].values():
        path = f"{item['hash'][:2]}/{item['hash']}"
        jobs.append((inside(HOME / "assets/objects", path), f"{OBJECTS}/{path}", item["hash"],
                     [d / "assets/objects" / path for d in LAUNCHERS]))
    print(f"checking {len(jobs)} files, the first time takes a while", flush=True)
    with ThreadPoolExecutor(16) as pool:
        for future in [pool.submit(fetch, *job) for job in jobs]:
            future.result()
    return game, jars


def find_java(wanted, own=None):
    names = [own] if own else [shutil.which("java"), *glob.glob("/usr/lib/jvm/*/bin/java"),
                               *glob.glob("/Library/Java/JavaVirtualMachines/*/Contents/Home/bin/java")]
    found = {}
    for name in filter(None, names):
        try:
            text = subprocess.run([name, "-version"], capture_output=True, text=True, timeout=20).stderr
        except (OSError, subprocess.TimeoutExpired):
            continue
        match = re.search(r'version "(\d+)', text)
        if match and int(match[1]) >= wanted:
            found.setdefault(int(match[1]), name)
    if not found:
        raise RuntimeError(f"Java {wanted} or newer is needed")
    return found[min(found)]


def write_options(jar):
    """Keep what the user changed in the game, enforce only what the camera needs."""
    path = HOME / "game/options.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        lines = [line for line in path.read_text().splitlines() if not line.startswith("pauseOnLostFocus:")]
        path.write_text("\n".join([*lines, "pauseOnLostFocus:false"]) + "\n")
        return
    with zipfile.ZipFile(jar) as z:
        data_version = json.loads(z.read("version.json"))["world_version"]
    path.write_text("\n".join(f"{k}:{v}" for k, v in {"version": data_version, **OPTIONS}.items()) + "\n")


def write_server_list(port):
    """One entry in the multiplayer menu, to come back by hand after the bot was restarted."""
    def text(value):
        return len(value).to_bytes(2, "big") + value.encode()
    entry = b"\x08" + text("name") + text("The bot's eyes") + b"\x08" + text("ip") + text(f"127.0.0.1:{port}") + b"\x00"
    servers = b"\x09" + text("servers") + b"\x0a" + (1).to_bytes(4, "big") + entry
    (HOME / "game/servers.dat").write_bytes(b"\x0a\x00\x00" + servers + b"\x00")


def main():
    HOME.mkdir(exist_ok=True)
    lock = (HOME / "lock").open("w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        sys.exit("the window is already open")
    mirror = ask_bot()
    version = mirror["version"]
    game, jars = prepare(version)
    java = find_java(game.get("javaVersion", {}).get("majorVersion", 17), settings().get("CAMERA_JAVA"))
    write_options(jars[-1])
    write_server_list(mirror["port"])
    print("opening the window", flush=True)
    process = subprocess.Popen(
        [java, "-Xmx2G", *(["-XstartOnFirstThread"] if SYSTEM == "osx" else []),
         "-cp", ":".join(map(str, jars)), game["mainClass"],
         "--username", mirror["name"], "--uuid", "0" * 32, "--accessToken", "0", "--version", version,
         "--gameDir", str(HOME / "game"), "--assetsDir", str(HOME / "assets"),
         "--assetIndex", game["assetIndex"]["id"], "--quickPlayMultiplayer", f"127.0.0.1:{mirror['port']}"],
        cwd=HOME / "game", stdin=subprocess.DEVNULL)
    def remind():
        # A restarted bot opens its door only when asked
        while True:
            time.sleep(5)
            try:
                ask_bot()
            except SystemExit:
                pass
    threading.Thread(target=remind, daemon=True).start()
    try:
        sys.exit(process.wait())
    except KeyboardInterrupt:
        process.terminate()


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError) as e:
        sys.exit(f"error: {e}")
