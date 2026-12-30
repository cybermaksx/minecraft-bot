// Building: turns a plan of boxes into blocks, from the ground up.
const { goals } = require('mineflayer-pathfinder')
const { Vec3 } = require('vec3')
const { Aborted, matches } = require('./skills')

const LIMIT = 3000 // blocks in one plan
const NEVER = /^(chest|trapped_chest|barrel|.*shulker_box|.*_bed|bedrock)$/ // losing these hurts
const FACES = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].map(f => new Vec3(...f))
const air = b => !b || /^(air|cave_air|void_air|water|lava)$/.test(b.name)
const replaceable = b => air(b) || /^(short_grass|grass|tall_grass|fern|snow|leaf_litter|dead_bush)$/.test(b.name)
// wall_torch is a torch that found a wall
const same = (name, item) => matches(name, item) || name.replace('wall_', '') === item

// Boxes to single blocks. A later box wins, so a door may replace a piece of wall
function expand (parts, registry) {
  if (!Array.isArray(parts) || !parts.length) throw new Error('parts must be a non-empty list')
  const plan = new Map()
  for (const { item, from, to = from, hollow = false, facing } of parts) {
    if (typeof item !== 'string' || !/^[a-z0-9_]{1,64}$/.test(item)) throw new Error('item must look like oak_planks')
    if (!['air', 'planks', 'log', 'stone', 'wool', 'door'].includes(item) && !registry.itemsByName[item]) throw new Error(`no such block: ${item}`)
    for (const p of [from, to]) {
      if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isInteger)) throw new Error('from and to must be [x, y, z] of whole numbers')
    }
    const lo = from.map((v, i) => Math.min(v, to[i]))
    const hi = from.map((v, i) => Math.max(v, to[i]))
    if (hi.reduce((n, v, i) => n * (v - lo[i] + 1), 1) > LIMIT * 4) throw new Error('this box is too big')
    for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) for (let z = lo[2]; z <= hi[2]; z++) {
      // Hollow means walls only: no floor and no roof
      if (hollow && x > lo[0] && x < hi[0] && z > lo[2] && z < hi[2]) continue
      const pos = new Vec3(x, y, z)
      plan.set(pos.toString(), { pos, item, facing })
    }
  }
  if (plan.size > LIMIT) throw new Error(`${plan.size} blocks is too much for one plan, the limit is ${LIMIT}`)
  return plan
}

class Builder {
  constructor (skills, parts) {
    this.s = skills
    this.bot = skills.bot
    this.plan = expand(parts, this.bot.registry)
    this.scaffold = new Map() // blocks put under our feet on the way, removed at the end
  }

  ready ({ pos, item }) {
    const b = this.bot.blockAt(pos)
    if (!b) return false // not loaded yet
    if (item !== 'air') return same(b.name, item)
    // The upper half of a door belongs to the block below
    const below = this.plan.get(pos.offset(0, -1, 0).toString())
    return air(b) || (/_door$/.test(b.name) && below && same(b.name, below.item))
  }

  left () { return [...this.plan.values()].filter(c => !this.ready(c)) }

  missing () {
    const need = {}
    for (const { item } of this.left()) if (item !== 'air') need[item] = (need[item] || 0) + 1
    return Object.entries(need).map(([item, n]) => [item, n - this.s.count(item)]).filter(([, n]) => n > 0)
  }

  async run () {
    const { bot, s } = this
    const cells = [...this.plan.values()]
    const middle = cells.reduce((p, c) => p.plus(c.pos), new Vec3(0, 0, 0)).scaled(1 / cells.length)
    if (bot.entity.position.distanceTo(middle) > 40) await s.near(middle, 16, 300000)
    const lacking = this.missing()
    if (lacking.length) throw new Error(`not enough materials, still need: ${lacking.map(([i, n]) => `${i} x${n}`).join(', ')}`)

    const place = bot.placeBlock
    bot.placeBlock = (ref, face, ...rest) => {
      const at = ref.position.plus(face)
      if (!this.plan.has(at.toString())) this.scaffold.set(at.toString(), at)
      return place.call(bot, ref, face, ...rest)
    }
    s.building = this.plan
    try {
      let reason = ''
      // Repeat while there is progress: a block may only fit after its neighbours
      for (let before = Infinity; ;) {
        const todo = this.left()
        if (!todo.length || todo.length >= before) break
        before = todo.length
        s.log(`building, blocks left: ${todo.length}`)
        const me = bot.entity.position
        const byLayer = (a, b) => a.pos.y - b.pos.y || a.pos.distanceTo(me) - b.pos.distanceTo(me)
        const dig = todo.filter(c => !replaceable(bot.blockAt(c.pos))).sort((a, b) => byLayer(b, a))
        const put = todo.filter(c => c.item !== 'air').sort(byLayer)
        for (const [list, work] of [[dig, c => this.clear(c.pos)], [put, c => this.put(c)]]) {
          for (const cell of list) {
            if (this.ready(cell)) continue
            try { await work(cell) } catch (e) {
              if (e instanceof Aborted) throw e
              reason = e.message
            }
          }
        }
      }
      for (const [key, pos] of [...this.scaffold].sort((a, b) => b[1].y - a[1].y)) {
        try {
          if (!air(bot.blockAt(pos))) await this.clear(pos)
          this.scaffold.delete(key)
        } catch (e) { if (e instanceof Aborted) throw e }
      }
      const n = this.left().length
      if (n) throw new Error(`${n} of ${this.plan.size} blocks are not done: ${reason}`)
    } finally {
      s.building = null
      bot.placeBlock = place
      bot.setControlState('sneak', false)
    }
  }

  async clear (pos) {
    const { bot, s } = this
    const block = bot.blockAt(pos)
    if (!block || air(block)) return
    if (NEVER.test(block.name)) throw new Error(`will not break ${block.name}`)
    if (!block.diggable) throw new Error(`cannot dig ${block.name}`)
    if (s.nearLava(pos)) throw new Error('there is lava right behind it')
    await s.goto(new goals.GoalLookAtBlock(pos, bot.world, { reach: 4 }), 60000)
    await s.dig(bot.blockAt(pos))
    await s.pickup(pos, 3)
  }

  async put ({ pos, item, facing }, patience = 60000) {
    const { bot, s } = this
    if (!s.count(item)) throw new Error(`no ${item} in the inventory`)
    const refs = () => FACES.filter(f => bot.blockAt(pos.plus(f))?.boundingBox === 'block')
    if (!refs().length) throw new Error('nothing to attach the block to')
    const goal = new goals.GoalPlaceBlock(pos, bot.world, { range: 4, faces: refs(), facing })
    await s.goto(goal, patience)
    const now = bot.blockAt(pos)
    if (!replaceable(now)) throw new Error(`the spot is taken by ${now.name}`)
    const face = goal.getFaceAndRef(bot.entity.position.offset(0, 1.6, 0))?.face || refs()[0]
    if (!face) throw new Error('nothing to attach the block to')
    await s.guard(bot.equip(s.items(item)[0], 'hand'))
    bot.setControlState('sneak', true) // otherwise clicking a chest or a table opens it
    try {
      await s.wait(60)
      await s.guard(bot.placeBlock(bot.blockAt(pos.plus(face)), face.scaled(-1)), 8000)
    } finally {
      bot.setControlState('sneak', false)
    }
  }
}

module.exports = { Builder }
