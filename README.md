# minecraft-bot

An autonomous Minecraft survival bot built on [mineflayer](https://github.com/PrismarineJS/mineflayer), with a Python control panel.

Its goal is to fill a chest at home with diamonds and iron. On the way it gathers wood and stone,
crafts tools and armor, hunts and cooks, fights or flees from mobs, takes shelter at night,
and tries to recover its items after death.

## Requirements

- Node.js 22+
- Python 3.9+ (standard library only), Linux or macOS
- Java 17+, only for servers newer than 26.1 (see `VIAPROXY`)

## Setup

    npm install
    cp .env.example .env    # set HOST, PORT, BOT_USERNAME

mineflayer supports servers up to 26.1. For newer ones set `VIAPROXY=1` and `VERSION=26.1`:
`play.sh` then downloads [ViaProxy](https://github.com/ViaVersion/ViaProxy), verifies its checksum
and connects through it.

## Control panel

    ./panel.py                 # live log, status bar and command line
    ./panel.py -c "status"     # one command, for scripts

Type `start` to launch the bot. It keeps playing after the panel is closed; `shutdown` stops it.
The full log is in `bot.log`.

| Command | Action |
| --- | --- |
| `start` / `shutdown` | launch the bot / leave the server and stop |
| `status`, `inv` | current task, health, position / inventory |
| `stop` / `go` | stand still (it will not defend itself) / resume its own plan |
| `get <item> [n]` | get an item, e.g. `get raw_iron 5` |
| `drop <item>` | throw matching items out |
| `come <player>`, `follow <player>` | walk to / follow a visible player |
| `goto <x> <y> <z>` | walk to coordinates |
| `deposit` | take loot to the home chest |
| `home` | save the nearest bed as home |
| `say <text>` | write to the game chat |
| `exit` | close the panel |

`stop` and `follow` last until `go`. Other orders run once, then the bot returns to its plan.

Players listed in `OWNERS` can use the same commands in the game chat with a `!` prefix, e.g. `!come`.

## Home

Home is the bed the bot respawns at. It is stored in `home.json`; set it by hand with `BED=x,y,z`
in `.env`. Loot goes to a chest or barrel within 10 blocks of the bed; if there is none, the bot
crafts one. It does not dig within 14 blocks of the bed when finding its way.

## Files

- `bot.js`: connection, chat, reconnecting
- `brain.js`: priorities, what to do now
- `skills.js`: mining, crafting, combat, chest
- `commands.js`, `control.js`: commands and the local control socket
- `panel.py`: control panel
- `play.sh`: launcher

## Notes

Many public servers forbid bots. Use it on your own server or where bots are allowed.
Log-built houses away from home may be mistaken for trees.
