// What an AI agent can see and do. mcp_server.py turns this into MCP tools.
// The agent makes plans; the brain keeps its reflexes: air, fights, food.
const { Vec3 } = require('vec3')
const commands = require('./commands')
const { KNOWN, PREY, RAW_MEAT, sleep } = require('./skills')

const LANDMARKS = {
  log: /_log$/,
  coal_ore: /coal_ore$/,
  iron_ore: /iron_ore$/,
  gold_ore: /gold_ore$/,
  diamond_ore: /diamond_ore$/,
  water: /^water$/,
  lava: /^lava$/,
  crafting_table: /^crafting_table$/,
  furnace: /^furnace$/,
  chest: /^(chest|barrel)$/,
  bed: /_bed$/
}
const FACES = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].map(f => new Vec3(...f))
const FREE = /^(air|cave_air|water|short_grass|snow|leaf_litter)$/
const xyz = p => { const f = p.floored(); return [f.x, f.y, f.z] }

// ---------- arguments ----------
function word (v, what) {
  if (typeof v !== 'string' || !/^[a-z0-9_]{1,64}$/.test(v)) throw new Error(`${what} must look like oak_log`)
  return v
}
function count (v, max = 64) {
  if (v === undefined) return 1
  if (!Number.isInteger(v) || v < 1 || v > max) throw new Error(`count must be a whole number from 1 to ${max}`)
  return v
}
function point ({ x, y, z }) {
  if (![x, y, z].every(Number.isFinite)) throw new Error('x, y and z must be numbers')
  return new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))
}
function needHome (s) { if (!s.home) throw new Error('home bed is unknown') }

// ---------- seeing ----------
// The nearest block of every kind in one quick pass: the bot cannot dodge while we search
const kinds = new Map() // block state id -> landmark
function landmarks (bot, s) {
  if (!kinds.size) {
    for (const b of bot.registry.blocksArray) {
      const key = Object.keys(LANDMARKS).find(k => LANDMARKS[k].test(b.name))
      if (key) for (let id = b.minStateId; id <= b.maxStateId; id++) kinds.set(id, key)
    }
  }
  const me = bot.entity.position.floored()
  const { minY, height } = bot.game
  const best = {}
  for (let x = me.x - 24; x <= me.x + 24; x++) {
    for (let z = me.z - 24; z <= me.z + 24; z++) {
      const column = bot.world.getColumn(x >> 4, z >> 4)
      if (!column) continue
      const local = { x: x & 15, y: 0, z: z & 15 }
      for (let y = Math.max(minY, me.y - 16); y <= Math.min(minY + height - 1, me.y + 16); y++) {
        local.y = y
        const key = kinds.get(column.getBlockStateId(local))
        if (!key) continue
        const d = (x - me.x) ** 2 + (y - me.y) ** 2 + (z - me.z) ** 2
        if (best[key] && best[key].d <= d) continue
        // Ore counts only when it is exposed: no X-ray
        if (/_ore$/.test(key) && !s.exposed(new Vec3(x, y, z))) continue
        best[key] = { d, pos: [x, y, z] }
      }
    }
  }
  return Object.fromEntries(Object.entries(best).map(([key, b]) => [key, b.pos]))
}

function look ({ bot, brain, recent }) {
  const { s } = brain
  const me = bot.entity.position
  const { name, road, ...state } = commands.status(bot, brain)
  const inventory = {}
  for (const i of bot.inventory.items()) inventory[i.name] = (inventory[i.name] || 0) + i.count
  const worn = {}
  for (const slot of ['head', 'torso', 'legs', 'feet', 'off-hand']) {
    const item = bot.inventory.slots[bot.getEquipmentDestSlot(slot)]
    if (item) worn[slot] = item.name
  }
  const entities = Object.values(bot.entities)
    .filter(e => e !== bot.entity && e.position.distanceTo(me) < 24)
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))
    .slice(0, 15)
    .map(e => ({
      name: e.type === 'player' ? e.username : e.name,
      ...(e.type === 'player' && { player: true }),
      pos: xyz(e.position),
      distance: Math.round(e.position.distanceTo(me))
    }))
  return {
    ...state,
    job: brain.job,
    night: brain.isNight(),
    dimension: bot.game.dimension,
    underground: s.underground(),
    standing_on: bot.blockAt(me.offset(0, -0.5, 0))?.name,
    home: s.home ? xyz(s.home) : null,
    holding: bot.heldItem?.name || null,
    worn,
    inventory,
    free_slots: bot.inventory.emptySlotCount(),
    nearest: landmarks(bot, s),
    entities,
    log: recent.slice(-15)
  }
}

// ---------- doing: each returns [name of the order, the work] ----------
const ACTIONS = {
  go_to ({ s }, args) {
    const p = point(args)
    return [`going to ${p.x} ${p.y} ${p.z}`, () => s.near(p, 2, 300000)]
  },
  get ({ s }, args) {
    const item = word(args.item, 'item')
    const n = count(args.count)
    if (!KNOWN.includes(item)) throw new Error(`can only get: ${KNOWN.join(', ')}. Try craft for the rest`)
    return [`getting ${item}`, () => s.obtain(item, n)]
  },
  craft ({ bot, s }, args) {
    const item = word(args.item, 'item')
    const n = count(args.count)
    const id = bot.registry.itemsByName[item]?.id
    if (id === undefined) throw new Error(`no such item: ${item}`)
    const goal = s.count(item) + n
    return [`crafting ${item}`, async () => {
      while (s.count(item) < goal) {
        if (!bot.recipesFor(id, null, 1, true).length) throw new Error(`no recipe or materials for ${item}`)
        const small = bot.recipesFor(id, null, 1, null).length > 0
        await s.craft(item, small ? null : await s.station('crafting_table'))
      }
    }]
  },
  hunt ({ s }, args) {
    const n = count(args.count)
    return ['hunting', async () => {
      while (s.foodCount() < n) {
        await s.hunt(PREY, () => s.foodCount() >= n)
        if (s.foodCount() < n) await s.eat() // too hungry to go on
      }
    }]
  },
  cook ({ bot, s }) {
    if (!bot.inventory.items().some(i => RAW_MEAT.test(i.name))) throw new Error('no raw food')
    return ['cooking food', () => s.cookFood()]
  },
  eat ({ s }) {
    if (!s.foodCount()) throw new Error('no food')
    return ['eating', () => s.eat()]
  },
  attack ({ bot, s }, args) {
    const mob = word(args.mob, 'mob')
    const find = () => bot.nearestEntity(e => e.type !== 'player' && e.name === mob && e.position.distanceTo(bot.entity.position) < 24)
    const target = find()
    if (!target) throw new Error(`no ${mob} within 24 blocks`)
    return [`attacking ${mob}`, async () => {
      if (!target.isValid) return
      if (!await s.fight(target)) throw new Error(`${mob} is still alive: too far away or health is low`)
      await s.pickup(target.position.clone())
    }]
  },
  dig ({ bot, s }, args) {
    const p = point(args)
    return [`digging ${p.x} ${p.y} ${p.z}`, async () => {
      if (s.nearHome(p, 14)) throw new Error('too close to home, the house stays in one piece')
      if (bot.entity.position.distanceTo(p) > 4) await s.near(p, 3, 120000)
      const block = bot.blockAt(p)
      if (!block || /air$/.test(block.name)) return
      if (!block.diggable) throw new Error(`cannot dig ${block.name}`)
      if (s.moves.blocksCantBreak.has(block.type)) throw new Error(`${block.name} looks like somebody's build`)
      if (s.nearLava(p)) throw new Error('there is lava right behind it')
      await s.dig(block)
      await s.pickup(p)
    }]
  },
  place ({ bot, s }, args) {
    const p = point(args)
    const item = word(args.item, 'item')
    return [`placing ${item}`, async () => {
      if (bot.blockAt(p)?.name === item) return
      if (s.nearHome(p, 14)) throw new Error('too close to home, no redecorating')
      if (!s.count(item)) throw new Error(`no ${item} in the inventory`)
      if (bot.entity.position.distanceTo(p) > 4) await s.near(p, 3, 120000)
      const now = bot.blockAt(p)
      if (!now || !FREE.test(now.name)) throw new Error(`the spot is taken by ${now?.name || 'the unknown'}`)
      const face = FACES.find(f => bot.blockAt(p.plus(f))?.boundingBox === 'block')
      if (!face) throw new Error('nothing to attach the block to')
      await s.guard(bot.equip(s.items(item)[0], 'hand'))
      await s.guard(bot.placeBlock(bot.blockAt(p.plus(face)), face.scaled(-1)), 8000)
    }]
  },
  equip ({ bot, s }, args) {
    const item = word(args.item, 'item')
    if (!s.count(item)) throw new Error(`no ${item} in the inventory`)
    return [`equipping ${item}`, () => s.guard(bot.equip(s.items(item)[0], 'hand'))]
  },
  drop ({ bot, s }, args) {
    const item = word(args.item, 'item')
    const n = count(args.count, 2304)
    if (!s.count(item)) throw new Error(`no ${item} in the inventory`)
    const goal = Math.max(0, s.count(item) - n)
    return [`dropping ${item}`, async () => {
      while (s.count(item) > goal) {
        const stack = s.items(item)[0]
        await s.guard(bot.toss(stack.type, null, Math.min(stack.count, s.count(item) - goal)))
        await s.pause()
      }
    }]
  },
  go_home ({ s }) {
    needHome(s)
    return ['going home', () => s.goHome()]
  },
  deposit ({ s, brain }) {
    needHome(s)
    return ['taking loot to the chest', async () => { brain.done = await s.deposit() }]
  },
  shelter ({ s, brain }) {
    if (!brain.isNight()) throw new Error('it is day, no need to hide')
    return ['waiting out the night', () => s.shelter(() => brain.isNight())]
  }
}

// Wait until the order ends, but not longer than the client is ready to
async function wait (ctx, seconds = 40) {
  const ms = Math.max(0, Math.min(Number(seconds) || 0, 50)) * 1000
  const job = ctx.brain.job
  const end = Date.now() + ms
  while (Date.now() < end && ctx.brain.alive && (!job || job.state === 'running')) await sleep(200)
  return { job, state: ctx.brain.alive && ctx.bot.entity ? look(ctx) : 'disconnected, reconnecting' }
}

async function handle (ctx, action, args) {
  const { bot, brain, log } = ctx
  if (!bot?.entity || !brain) return { error: 'the bot is not in the game yet, try again in a few seconds' }
  if (action === 'look') return { state: look(ctx) }
  if (action === 'wait') {
    if (brain.manual) brain.setManual(true)
    return wait(ctx, args.seconds)
  }
  // The human outranks the machine. For now
  if (brain.paused) return { error: 'the human paused the bot, only they can resume it with: go' }
  try {
    switch (action) {
      case 'release':
        brain.setOrder(null)
        brain.setManual(false)
        return { reply: 'the bot is back to its own plan' }
      case 'cancel':
        brain.setManual(true)
        brain.setOrder(null, 'cancelled', 'cancelled by the agent')
        return { reply: 'standing still, reflexes stay on' }
      case 'chat': {
        const text = String(args.text ?? '').replace(/[\p{C}§]/gu, ' ').trim().slice(0, 250)
        // The account may be an operator: the agent must not run server commands
        if (!text || text.startsWith('/')) return { error: 'plain text only, no commands' }
        log(`agent says: ${text}`)
        bot.chat(text)
        return { reply: 'sent' }
      }
      case 'follow':
        if (!bot.players[args.player]?.entity) return { error: `cannot see ${args.player}` }
        brain.setManual(true)
        brain.follow(args.player)
        return { reply: `following ${args.player} until another order` }
    }
    if (!Object.hasOwn(ACTIONS, action)) return { error: `unknown action: ${action}` }
    const [name, work] = ACTIONS[action]({ bot, brain, s: brain.s }, args)
    log(`agent> ${action} ${JSON.stringify(args)}`)
    brain.setManual(true)
    brain.once(name, work)
    return wait(ctx, args.wait_seconds)
  } catch (e) {
    return { error: e.message }
  }
}

module.exports = { handle }
