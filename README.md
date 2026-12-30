# minecraft_vibegaming

**Vibegaming**: like vibecoding, but you don't play the game either.

You used to come home from work and mine diamonds. Now a Node.js process mines diamonds
while you watch its logs in a terminal. This is called progress. You are basically
middle management.

![The control panel: log, bot status, road to riches, chest and progress charts](docs/panel.svg)

*Demo data. The real chart is flatter, and we are proud of it.*

## What it does

One dream: **a chest at home full of diamonds and iron.** To get there it:

- punches trees, as is tradition
- crafts tools and armor
- hunts, cooks and eats (once let itself drop to 2 food because it was *too busy hunting*)
- runs from creepers, and fights them when running fails
- digs a hole at night and sits in it, like the rest of us
- comes back for its stuff after dying
- opens doors **and closes them behind itself**, which already beats most of your friends

## How it works

### The brain cell

Every time it finishes something, or something starts biting it, the bot asks itself
one question: "what is the most urgent problem in my life?"

```mermaid
flowchart TD
    A(["What now?"]) --> B{"Running out of air?"}
    B -- yes --> B1["Swim up. Regret everything"]
    B -- no --> C{"Is something trying to kill me?"}
    C -- "yes, and I'm healthy" --> C1["Fight"]
    C -- "creeper, witch or low health" --> C2["Run. Heroically"]
    C -- no --> D{"Did the human give an order?"}
    D -- yes --> D1["Fine, whatever"]
    D -- no --> E{"Hungry or hurt?"}
    E -- yes --> E1["Snack break"]
    E -- no --> F{"Night, and I'm outside?"}
    F -- yes --> F1["Sit in a hole until morning"]
    F -- no --> G{"Pockets full of loot?"}
    G -- yes --> G1["Carry it to the chest at home"]
    G -- no --> H{"Missing tools, armor or food?"}
    H -- yes --> H1["Craft, smelt, hunt"]
    H -- no --> I["Mine diamonds and iron"]
    B1 & C1 & C2 & D1 & E1 & F1 & G1 & H1 & I --> A
```

### The road to riches

```mermaid
flowchart LR
    T["Punch tree"] --> W["Wooden pickaxe"] --> S["Stone pickaxe"] --> F["Furnace"] --> P["Iron pickaxe"] --> C["Iron armor"] --> D["Diamonds"] --> H["Chest at home"]
    H -- "not full yet" --> D
    P & C & D -. "died, lol" .-> T
```

### Who talks to whom

```mermaid
flowchart LR
    You(["You, supervising"]) --> Panel["panel.py"]
    Panel -- "commands" --> Bot["bot.js"]
    Bot -- "bot.log, progress.csv" --> Panel
    Bot --> Brain["brain.js: decides"] --> Skills["skills.js: suffers"]
    Skills --> Proxy["ViaProxy, only for new servers"] --> Server[("Minecraft server")]
```

## Hall of fame

| What happened | Lesson learned |
| --- | --- |
| Creeper, in a mine, carrying all the iron | added "do not hug creeper" |
| Witch, far from home, looking for a snack | added "do not hug witch" |
| Drowned, mining iron at the bottom of a lake | invented breathing |
| Not a death: danced in seaweed for six minutes | learned that kelp is wet |
| Cause unknown | he knew too much |
| Not a death, just sad: trapped in its own bedroom by a closed door | invented doors |

Diamonds in the chest at the time of writing: **21**. The vibes remain immaculate.

## Install

You need Node.js 22+, Python 3.9+ on Linux or macOS, and no self-respect as a gamer.

    git clone https://github.com/cybermaksx/minecraft_vibegaming.git
    cd minecraft_vibegaming
    npm install
    cp .env.example .env    # set HOST, PORT, BOT_USERNAME
    ./panel.py              # then type: start

**Server newer than 26.1?** mineflayer can't speak that yet. Set `VIAPROXY=1` and `VERSION=1.20.1`,
install Java 17+, and `play.sh` will download [ViaProxy](https://github.com/ViaVersion/ViaProxy),
check its checksum and let it do the translating.

## The vibegaming cockpit

`./panel.py` shows a live log, the bot's health, the road to riches, how full the chest is, and charts
of diamonds and iron over the last 24 hours. When a line goes down, somebody died.
Make the window at least 90x30 to see it all, or run `./panel.py --demo` to see what success looks like.

Closing it does not stop the bot. The grind never stops. `./panel.py -c "status"` sends one command, for when even opening
a panel is too much gaming.

| Command | What happens |
| --- | --- |
| `start` / `shutdown` | begin vibegaming / touch grass |
| `status`, `inv` | what it's doing / what's in its pockets |
| `watch` | open the real Minecraft and see through the bot's eyes |
| `watch browser`, `watch outside` | a simpler picture in the browser: its eyes / a camera next to it |
| `stop` / `go` | stand still, *not even defending itself* / resume its own plan |
| `get <item> [n]` | `get raw_iron 5`: you ask, it suffers |
| `drop <item>` | throw matching items on the floor |
| `come <player>`, `follow <player>` | walk to / follow a player it can see |
| `goto <x> <y> <z>`, `goto home` | walk there |
| `deposit` | carry the loot to the home chest |
| `home` | "this bed is my bed now" |
| `/<command>` | any server command, as the bot's player: `/tp`, `/give`, `/time set day`. Whether it works depends on its rights. `/stop` stops the bot, not the server. You're welcome |
| `say <text>` | talk in chat, pretend you're there |
| `exit` | close the panel, the bot keeps grinding |

`stop` and `follow` last until `go`. Everything else runs once, then it goes back to its dream.

Put your nickname in `OWNERS` and you can boss it around from the game chat too: `!come`, `!status`.
If somebody asks "are you a bot?", it says yes. It has more integrity than most players.

## Let an AI play instead

You already don't play the game. Now you don't even have to tell the bot what to do.
`mcp_server.py` is an [MCP](https://modelcontextprotocol.io) server, so Claude Code, Cursor or any
other MCP client can take the controls. You have been promoted to shareholder.

    ./panel.py -c start
    claude mcp add minecraft -- python3 "$PWD/mcp_server.py"

Then tell your agent something like *"play Minecraft: get an iron pickaxe, then bring home five diamonds"*.
For other clients, the command is `python3` and the argument is the full path to `mcp_server.py`.
It needs nothing but the Python standard library.

```mermaid
flowchart LR
    You(["You, a shareholder"]) -- "get rich" --> AI["AI agent: strategy"]
    AI -- "MCP tools" --> MCP["mcp_server.py"] -- "control.sock" --> Bot["The bot: legs, sword, panic"]
    Bot -- "job result, surroundings" --> AI
    Bot --> Server[("Minecraft server")]
```

| Tools | What for |
| --- | --- |
| `look`, `wait` | see everything around, wait for the current job |
| `get`, `craft`, `hunt`, `cook`, `eat` | the economy |
| `go_to`, `go_home`, `follow`, `shelter` | going places, or refusing to |
| `build`, `dig` | a house in one call / a hole in one call |
| `attack`, `equip`, `drop`, `deposit`, `chat` | everything else |
| `cancel`, `release` | stop / give the bot its own dream back |

The AI thinks in seconds and a creeper explodes in 1.5, so the bot keeps its reflexes: it breathes, eats,
fights and runs away on its own, then returns to the job. If the agent says nothing for five minutes,
the bot assumes it was unplugged and goes back to mining.

`build` takes a whole house at once: floor, walls, roof, door. The bot says what materials are missing, builds
from the ground up and takes its scaffolding away. Yes, it may build and dig at your home. You wanted a roommate.

It may also attack players, if you ask it to. Check what your server thinks about that; ours is an anarchy.

What the AI cannot do: run server commands, or break chests and beds. It does read the game chat, though, and strangers can
write there, so don't give it other powerful tools in the same session. `stop` in the panel overrules the AI until you type `go`.

## Spectator sport

`watch` opens the real Minecraft and shows the game through the bot's eyes: its hand, its hearts, its pockets,
its questionable decisions. You own the game, you see the game, you do not play the game. Peak vibegaming.

![The real Minecraft window showing what the bot sees, with a pig](docs/real.jpg)

*The pig does not know yet.*

No second account and no operator rights: nothing extra joins the server. The bot copies the packets it receives to a
window on your own computer (`mirror.js`), and whatever you press there goes nowhere. You cannot help it. Nobody can.

The first `watch` downloads the official client from Mojang into `camera/` (about 600 MB, or it borrows the files from
a launcher you already have). It needs Java 17+. The window has the version the bot speaks, so with ViaProxy and
`VERSION=1.20.1` newer blocks and mobs look like their older cousins. Chests and crafting tables do not open on screen.
If the bot program itself was restarted, go back to the server list and pick "The bot's eyes".

No Java, no problem: `watch browser` draws a simpler picture at `localhost:3007` with
[prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer) (up to 1.21.4), and `watch outside` puts the camera
next to the bot, like a nature documentary. It wants a browser with WebGL, so not LibreWolf. This viewer is an optional
dependency of about 370 MB, skip it with `npm install --omit=optional`.

## Home sweet home

Home is the bed it respawns at, stored in `home.json` (or set `BED=x,y,z` in `.env`). Moved house? Sleep in the new bed:
after its next death, which is never far away, the bot wakes up there and notices. Or type `home` when it stands next to the bed.
Loot goes into a chest or barrel within 10 blocks of the bed. No chest? It crafts one.
Yes, if your roommate's chest is there, your roommate just got richer.

## What's inside

- `brain.js`: decides what to do. Has one brain cell, uses it
- `skills.js`: actually does it
- `bot.js`: connects, chats, reconnects after being kicked. Persistent, like your ex
- `commands.js`, `control.js`: how you yell at it
- `mirror.js`, `camera.py`: the window you stare at instead of playing
- `viewer.js`: the budget version of that window, in a browser
- `stats.js`: remembers every death. Never forgives
- `panel.py`: where you yell at it
- `build.js`: lays bricks
- `agent.js`, `mcp_server.py`: where an AI yells at it, politely, in JSON
- `play.sh`: turns it on

## FAQ

**Is this cheating?** Many public servers ban bots. Use it on your own server or where bots are allowed.

**Will it eat my log cabin?** It leaves everything around any bed or door alone, its own or yours. It also knows that a tree
has leaves and a wall does not. This took longer to figure out than we would like to admit.

**Why not just play the game?** Sir, this is a vibegaming repository.

**How long until the chest is full?** It holds 1728 items. Somewhere between "many hours" and
"the heat death of the universe", depending on creepers.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). It is short, like the bot's lifespan.

## License

[I Don't Give A Fuck Public License](LICENSE). Do whatever you want. I don't give a fuck.
