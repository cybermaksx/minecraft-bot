// Commands shared by the in-game chat (!command) and the control panel.
const { Vec3 } = require('vec3')
const chores = require('./chores')
const stats = require('./stats')

const HELP = 'status | why | where | stats | inv | chest | stop | go | mine <ore> [n] | get <item> [n] | take <item> [n] | store | deposit | ' +
  'drop <item> | give <player> <item> [n] | goto <x> <y> <z> | goto home | goto <mark> | mark <name> | marks | come | follow <player> | guard [player] | ' +
  'farm | light | house [size] | queue <a>; <b> | goal <item> <n> | goal reset | home | say <text> | dance | roast'

// What the bot is doing and why, in plain words
const WHY = [
  [/^standing by/, 'you told me to stop. I only defend myself and breathe. Type go to release me'],
  [/^threat: (.*)/, m => `a ${m[1]} is too close, that comes before everything else`],
  [/^buried/, 'something fell on my head and I cannot breathe'],
  [/^drowning/, 'I am running out of air, so I swim up'],
  [/^looking for food/, 'I am starving and my pockets are empty. The order has to wait'],
  [/^eating/, 'I am hungry, and without food health does not come back'],
  [/^healing/, 'my health is low, so I wait until it is back'],
  [/^returning for my items/, 'I died and my things are still lying there. They vanish after five minutes'],
  [/^waiting out the night/, 'it is night and the monsters are out. I leave in the morning'],
  [/^taking loot/, 'I carry enough, it is safer in the chest than in my pockets'],
  [/^going home, it is far/, 'I am too far from home, so I walk back'],
  [/^(hunting|stocking up on food|cooking)/, 'I need a supply of food before I go anywhere dangerous'],
  [/^(wooden|stone|iron) (.*)/, m => `I have no ${m[0]} yet, and I need it to get further`],
  [/^(furnace|portable crafting table|shield)/, m => `I need a ${m[1]} on the road`],
  [/^stocking up on wood/, 'wood is needed for tools, and there is none in the mine'],
  [/^mining ore/, 'I have everything I need, so I mine what you want in the chest'],
  [/^chest is full/, 'the goal is reached. I have no dreams left. Give me one with: goal'],
  [/^waiting for the AI agent/, 'an AI agent has the controls and is thinking']
]

function why (bot, brain) {
  const task = brain.current
  const [re, text] = WHY.find(([re]) => re.test(task)) || []
  const reason = brain.order && brain.order.name === task ? 'you asked for it' : typeof text === 'function' ? text(task.match(re)) : text || 'no idea, honestly'
  const next = brain.queue.length ? `then: ${brain.queue[0]}` : `next big step: ${road(brain).find(([, done]) => !done)?.[0].toLowerCase() || 'none, we made it'}`
  return `${task}: ${reason}. ${next}`
}

function toward (from, to) {
  const dx = to.x - from.x
  const dz = to.z - from.z
  const d = Math.round(Math.hypot(dx, dz))
  const side = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'][Math.round(Math.atan2(dz, dx) / (Math.PI / 4) + 8) % 8]
  return `${Math.round(to.x)} ${Math.round(to.y)} ${Math.round(to.z)} (${d < 3 ? 'right here' : `${d} blocks ${side}`})`
}

function where (bot, brain) {
  const me = bot.entity.position
  const { lastDeath, places } = stats.get()
  const out = [`me: ${me.floored().toArray().join(' ')} in the ${bot.game.dimension.replace('minecraft:', '')}`]
  out.push(`home: ${brain.s.home ? toward(me, brain.s.home) : 'unknown'}`)
  if (lastDeath?.pos) {
    const [x, y, z] = lastDeath.pos
    out.push(`last death: ${toward(me, { x, y, z })}, ${Math.round((Date.now() - lastDeath.at) / 60000)} min ago, ${lastDeath.how}`)
  }
  for (const [name, [x, y, z]] of Object.entries(places)) out.push(`${name}: ${toward(me, { x, y, z })}`)
  return out.join(' | ')
}

function summary () {
  const { deaths, causes, mined } = stats.get()
  const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} x${v}`).join(', ')
  return `deaths: ${deaths}${Object.keys(causes).length ? ` (${top(causes, 5)})` : ''} | mined: ${top(mined, 10) || 'nothing yet, I just started counting'}`
}

const PERSISTENT = /^(follow|guard)\b/
const NAME = /^[\p{L}\p{N}_-]{1,24}$/u

// The road from punching trees to being rich. Dying sends you back to the start.
function road ({ s, done }) {
  const pick = s.tier('pickaxe')
  const { diamond, iron } = stats.get()
  return [
    ['Wooden pickaxe', pick >= 1],
    ['Stone pickaxe', pick >= 2],
    ['Furnace', pick >= 3 || s.count('furnace') > 0 || s.stations.length > 0],
    ['Iron pickaxe', pick >= 3],
    ['Iron chestplate', s.hasArmor('chestplate')],
    ['First diamond', s.count('diamond') + diamond > 0],
    ['Loot in the chest', diamond + iron > 0],
    ['Chest is full', !!done]
  ]
}

function status (bot, brain) {
  if (!bot?.entity || !brain) return { online: false }
  const p = bot.entity.position.floored()
  return {
    online: true,
    name: bot.username,
    task: brain.current,
    agent: brain.manual,
    health: Math.round(bot.health),
    food: bot.food,
    pos: [p.x, p.y, p.z],
    time: bot.time.timeOfDay,
    diamond: brain.s.count('diamond'),
    iron: brain.s.count('raw_iron') + brain.s.count('iron_ingot'),
    stored: stats.get(),
    road: road(brain)
  }
}

// user is the player who sent the command, or null for the panel. Returns the reply text.
function run (bot, brain, line, user = null) {
  const [cmd = '', ...args] = line.trim().replace(/^[/!]/, '').split(/\s+/)
  const st = status(bot, brain)
  if (!st.online) return 'the bot is not in the game yet'
  const player = name => bot.players[name]?.entity
  const log = brain.log
  const amount = v => v === undefined ? 1 : Number.isInteger(+v) && +v >= 1 && +v <= 640 ? +v : null
  switch (cmd.toLowerCase()) {
    case 'status':
      return `${st.task} | hp ${st.health} food ${st.food} | ${st.pos.join(' ')} | iron ${st.iron} diamonds ${st.diamond}`
    case 'stop':
      brain.setOrder({ name: 'standing by' })
      return 'standing by'
    case 'go':
      brain.queue = []
      brain.setManual(false)
      brain.setOrder(null)
      return 'back to my own plan'
    case 'home': {
      const pos = brain.setHome(16)
      return pos ? `home bed saved: ${pos.x} ${pos.y} ${pos.z}` : 'no bed nearby'
    }
    case 'follow':
    case 'come': {
      const name = args[0] || user
      if (!name) return `usage: ${cmd} <player>`
      const e = player(name)
      if (!e) return `cannot see ${name}`
      if (cmd.toLowerCase() === 'follow') brain.follow(name)
      else brain.once(`going to ${name}`, () => brain.s.near(e.position, 2))
      return `on my way to ${name}`
    }
    case 'goto': {
      if (args.at(-1)?.toLowerCase() === 'home') {
        if (!brain.s.home) return 'home bed is unknown'
        brain.once('going home', () => brain.s.goHome())
        return 'going home'
      }
      const place = stats.get().places[args[0]?.toLowerCase()]
      if (place && args.length === 1) {
        brain.once(`going to ${args[0]}`, async () => { await brain.s.travel(new Vec3(...place)) })
        return `on my way to ${args[0]}: ${toward(bot.entity.position, new Vec3(...place))}`
      }
      const [x, y, z] = args.map(Number)
      if (args.length !== 3 || ![x, y, z].every(Number.isFinite)) return 'usage: goto <x> <y> <z>, goto home, or goto <mark>'
      brain.once(`going to ${x} ${y} ${z}`, () => brain.s.travel(new Vec3(x, y, z)))
      return 'on my way'
    }
    case 'drop': {
      const items = bot.inventory.items().filter(i => args[0] && i.name.includes(args[0]))
      if (!items.length) return 'no such item'
      brain.once('dropping items', async () => {
        const e = user && player(user)
        if (e) await brain.s.near(e.position, 2)
        for (const i of items) await brain.s.guard(bot.tossStack(i))
      })
      return `dropping ${items.map(i => `${i.name} x${i.count}`).join(', ')}`
    }
    case 'get': {
      if (!args[0]) return 'usage: get <item> [n], for example: get raw_iron 5'
      const n = Math.max(1, Math.min(+args[1] || 1, 64))
      brain.once(`getting ${args[0]}`, () => brain.s.obtain(args[0], n))
      return `getting ${args[0]} x${n}`
    }
    case 'deposit':
      if (!brain.s.home) return 'home bed is unknown'
      brain.once('taking loot to the chest', async () => { brain.done = await brain.s.deposit() })
      return 'taking loot to the chest'
    case 'inv':
      return bot.inventory.items().map(i => `${i.name} x${i.count}`).join(', ') || 'empty'
    case 'why': return why(bot, brain)
    case 'where': return where(bot, brain)
    case 'stats': return summary()
    case 'roast': return chores.roast()
    case 'dance':
      brain.once('dancing', () => chores.dance(brain))
      return 'watch and learn'
    case 'mine': {
      const item = chores.ore(args[0]?.toLowerCase())
      const n = amount(args[1])
      if (!Object.hasOwn(chores.GATHER, item) || !n) return `usage: mine <ore> [n]. Ores: ${Object.keys(chores.GATHER).join(', ')}`
      const target = brain.s.count(item) + n
      brain.once(`mining ${item}`, () => chores.mine(brain, item, target, n))
      return `mining ${item} x${n}${brain.s.home ? ', then I take it home' : ''}`
    }
    case 'chest': {
      const seen = chores.chestReport()
      if (seen && args[0] !== 'look') return `${seen}. To check again: chest look`
      if (!brain.s.home) return 'home bed is unknown'
      brain.once('looking into the chest', async () => { await brain.s.withChest(async () => {}); log(`chest: ${chores.chestReport()}`) })
      return 'going to look, the answer will be in the log'
    }
    case 'take': {
      const n = amount(args[1])
      if (!args[0] || !n) return 'usage: take <item> [n]'
      if (!brain.s.home) return 'home bed is unknown'
      brain.once(`taking ${args[0]} from the chest`, () => chores.take(brain, args[0].toLowerCase(), n))
      return `going home for ${args[0]} x${n}`
    }
    case 'store':
      if (!brain.s.home) return 'home bed is unknown'
      brain.once('storing everything spare', () => chores.store(brain))
      return 'taking everything I do not need to the chest'
    case 'give': {
      const n = amount(args[2])
      if (!args[1] || !n) return 'usage: give <player> <item> [n]'
      if (!player(args[0])) return `cannot see ${args[0]}`
      if (!brain.s.count(args[1])) return `I have no ${args[1]}`
      brain.once(`giving ${args[1]} to ${args[0]}`, () => chores.give(brain, args[0], args[1], n))
      return `bringing ${args[1]} to ${args[0]}`
    }
    case 'guard':
      if (args[0] && !player(args[0])) return `cannot see ${args[0]}`
      if (!args[0] && !brain.s.home) return 'home bed is unknown'
      brain.guard(args[0])
      return `guarding ${args[0] || 'home'} until: go`
    case 'farm': {
      const n = chores.ripe(brain.s).length
      if (!n) return 'nothing ripe within 40 blocks of home'
      brain.once('farming', () => chores.farm(brain))
      return `harvesting ${n} plants`
    }
    case 'light':
      if (!brain.s.home) return 'home bed is unknown'
      brain.once('lighting up the place', () => chores.light(brain))
      return 'putting torches around home'
    case 'house': {
      const size = args[0] === undefined ? 5 : Number(args[0])
      if (![5, 7, 9].includes(size)) return 'usage: house [5, 7 or 9]'
      brain.once(`building a house ${size}x${size}`, chores.house(brain, size))
      return `looking for a flat place for a ${size}x${size} house`
    }
    case 'queue': {
      const lines = args.join(' ').split(';').map(l => l.trim()).filter(Boolean)
      if (!lines.length) return brain.queue.length ? `queue: ${brain.queue.join('; ')}` : 'the queue is empty. Usage: queue get log 20; goto home; store'
      if (lines[0] === 'clear') { brain.queue = []; return 'the queue is empty' }
      const bad = lines.find(l => /^(queue|stop|go|shutdown|watch|\/)/.test(l) && !/^goto\b|^goal\b/.test(l))
      if (bad) return `this cannot wait in a queue: ${bad}`
      if (lines.slice(0, -1).some(l => PERSISTENT.test(l))) return 'follow and guard never end, put them last'
      if (brain.queue.length + lines.length > 30) return 'the queue is too long, even for me'
      brain.queue.push(...lines)
      if (!brain.order) brain.s.abort('order')
      return `queued ${lines.length}, waiting in total: ${brain.queue.length}`
    }
    case 'mark': {
      const name = args[0]?.toLowerCase()
      const at = args.length === 4 ? args.slice(1).map(Number) : bot.entity.position.floored().toArray()
      if (!name || !NAME.test(name) || name === 'home' || ![1, 4].includes(args.length) || !at.every(Number.isFinite)) return 'usage: mark <name>, or mark <name> <x> <y> <z>'
      stats.set('places', { ...stats.get().places, [name]: at })
      return `marked ${name}: ${at.join(' ')}. To go there: goto ${name}`
    }
    case 'unmark': {
      const { [args[0]?.toLowerCase()]: gone, ...rest } = stats.get().places
      if (!gone) return 'no such mark'
      stats.set('places', rest)
      return 'forgotten'
    }
    case 'marks': return Object.entries(stats.get().places).map(([k, p]) => `${k}: ${p.join(' ')}`).join(' | ') || 'no marks yet, make one: mark mine'
    case 'goal': {
      const { goal } = stats.get()
      if (!args[0]) return goal ? `goal: ${goal.item} x${goal.n} in the chest` : 'goal: a chest full of diamonds and iron'
      if (args[0] === 'reset') {
        stats.set('goal', null)
        brain.applyGoal()
        return 'back to diamonds and iron'
      }
      const item = chores.ore(args[0].toLowerCase())
      const n = Number(args[1])
      if (!Object.hasOwn(chores.GATHER, item) || !Number.isInteger(n) || n < 1 || n > 1728) return `usage: goal <item> <1-1728>. Items: ${Object.keys(chores.GATHER).join(', ')}`
      stats.set('goal', { item, n })
      brain.applyGoal()
      return `new dream: ${item} x${n} in the chest. Tools and food still come first`
    }
    case 'say':
      if (!args.length) return 'usage: say <text>'
      bot.chat(args.join(' '))
      return 'sent'
    default:
      return HELP
  }
}

module.exports = { run, status }
