// Commands shared by the in-game chat (!command) and the control panel.
const stats = require('./stats')

const HELP = 'status | stop | go | come | follow <player> | goto <x> <y> <z> | goto home | get <item> [n] | drop <item> | deposit | inv | home | say <text>'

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
  switch (cmd.toLowerCase()) {
    case 'status':
      return `${st.task} | hp ${st.health} food ${st.food} | ${st.pos.join(' ')} | iron ${st.iron} diamonds ${st.diamond}`
    case 'stop':
      brain.setOrder({ name: 'standing by' })
      return 'standing by'
    case 'go':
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
      const [x, y, z] = args.map(Number)
      if (args.length !== 3 || ![x, y, z].every(Number.isFinite)) return 'usage: goto <x> <y> <z>, or: goto home'
      brain.once(`going to ${x} ${y} ${z}`, () => brain.s.near({ x, y, z }, 2, 300000))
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
    case 'say':
      if (!args.length) return 'usage: say <text>'
      bot.chat(args.join(' '))
      return 'sent'
    default:
      return HELP
  }
}

module.exports = { run, status }
