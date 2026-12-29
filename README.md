# minecraft-bot

**Vibegaming**: like vibecoding, but you don't play the game either.

You used to come home from work and mine diamonds. Now a Node.js process mines diamonds
while you watch its logs in a terminal. This is called progress. You are basically
middle management.

## What it does

One dream: **a chest at home full of diamonds and iron.** To get there it:

- punches trees, as is tradition
- crafts tools and armor
- hunts, cooks and eats (once let itself drop to 2 food because it was *too busy hunting*)
- runs from creepers, and fights them when running fails
- digs a hole at night and sits in it, like the rest of us
- comes back for its stuff after dying
- opens doors **and closes them behind itself**, which already beats most of your friends

## Hall of fame

| Cause of death | Lesson learned |
| --- | --- |
| Creeper, in a mine, carrying all the iron | added "do not hug creeper" |
| Witch, far from home, looking for a snack | added "do not hug witch" |
| Trapped in its own bedroom by a closed door | invented doors |

Diamonds in the chest at the time of writing: **0**. The vibes, however, are immaculate.

## Install

You need Node.js 22+, Python 3.9+ on Linux or macOS, and no self-respect as a gamer.

    npm install
    cp .env.example .env    # set HOST, PORT, BOT_USERNAME
    ./panel.py              # then type: start

**Server newer than 26.1?** mineflayer can't speak that yet. Set `VIAPROXY=1` and `VERSION=26.1`,
install Java 17+, and `play.sh` will download [ViaProxy](https://github.com/ViaVersion/ViaProxy),
check its checksum and let it do the translating.

## The vibegaming cockpit

`./panel.py` shows a live log, a status bar and a command line. Closing it does not stop the bot.
The grind never stops. `./panel.py -c "status"` sends one command, for when even opening
a panel is too much gaming.

| Command | What happens |
| --- | --- |
| `start` / `shutdown` | begin vibegaming / touch grass |
| `status`, `inv` | what it's doing / what's in its pockets |
| `stop` / `go` | stand still, *not even defending itself* / resume its own plan |
| `get <item> [n]` | `get raw_iron 5`: you ask, it suffers |
| `drop <item>` | throw matching items on the floor |
| `come <player>`, `follow <player>` | walk to / follow a player it can see |
| `goto <x> <y> <z>` | walk there |
| `deposit` | carry the loot to the home chest |
| `home` | "this bed is my bed now" |
| `say <text>` | talk in chat, pretend you're there |
| `exit` | close the panel, the bot keeps grinding |

`stop` and `follow` last until `go`. Everything else runs once, then it goes back to its dream.

Put your nickname in `OWNERS` and you can boss it around from the game chat too: `!come`, `!status`.
If somebody asks "are you a bot?", it says yes. It has more integrity than most players.

## Home sweet home

Home is the bed it respawns at, stored in `home.json` (or set `BED=x,y,z` in `.env`).
Loot goes into a chest or barrel within 10 blocks of the bed. No chest? It crafts one.
Yes, if your roommate's chest is there, your roommate just got richer.

## What's inside

- `brain.js`: decides what to do. Has one brain cell, uses it
- `skills.js`: actually does it
- `bot.js`: connects, chats, reconnects after being kicked. Persistent, like your ex
- `commands.js`, `control.js`: how you yell at it
- `panel.py`: where you yell at it
- `play.sh`: turns it on

## FAQ

**Is this cheating?** Many public servers ban bots. Use it on your own server or where bots are allowed.

**Will it eat my log cabin?** It leaves everything around its bed alone. Any other log cabin is,
from its point of view, a very organized forest.

**Why not just play the game?** Sir, this is a vibegaming repository.

## License

[I Don't Give A Fuck Public License](LICENSE). Do whatever you want. I don't give a fuck.
