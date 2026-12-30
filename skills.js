// Skills: walking, mining, crafting, smelting, fighting, eating, storing loot.
const { goals, Movements } = require('mineflayer-pathfinder')
const { Vec3 } = require('vec3')
const stats = require('./stats')

const sleep = ms => new Promise(r => setTimeout(r, ms))
const rand = (a, b) => a + Math.random() * (b - a)

class Aborted extends Error {}
const WET = /^(water|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/

// Groups of interchangeable items
const GROUPS = {
  log: /^(?!stripped).*_(log|stem)$/,
  planks: /_planks$/,
  stone: /^(cobblestone|cobbled_deepslate|blackstone)$/,
  wool: /_wool$/,
  bed: /_bed$/,
  coal: /^(coal|charcoal)$/,
  door: /^(?!iron).*_door$/
}
const matches = (name, want) => GROUPS[want] ? GROUPS[want].test(name) : name === want

// What is mined from which blocks: blocks, minimum pickaxe tier, exposed only, mining level
const GATHER = {
  log: { blocks: GROUPS.log, tier: 0 },
  // No cobblestone: where it lies in the open, somebody has put it there
  stone: { blocks: /^(stone|deepslate)$/, tier: 1 },
  dirt: { blocks: /^(dirt|grass_block)$/, tier: 0, exposed: true },
  sand: { blocks: /^sand$/, tier: 0, exposed: true },
  coal: { blocks: /^(deepslate_)?coal_ore$/, tier: 1, exposed: true, y: 45 },
  raw_iron: { blocks: /^(deepslate_)?iron_ore$/, tier: 2, exposed: true, y: 16 },
  raw_gold: { blocks: /^(deepslate_)?gold_ore$/, tier: 3, exposed: true, y: -16 },
  // -53 is just above the lava lakes, which start at -54
  diamond: { blocks: /^(deepslate_)?diamond_ore$/, tier: 3, exposed: true, y: -53 },
  redstone: { blocks: /^(deepslate_)?redstone_ore$/, tier: 3, exposed: true, y: -53 },
  lapis_lazuli: { blocks: /^(deepslate_)?lapis_ore$/, tier: 2, exposed: true, y: 0 },
  raw_copper: { blocks: /^(deepslate_)?copper_ore$/, tier: 2, exposed: true, y: 48 },
  emerald: { blocks: /^(deepslate_)?emerald_ore$/, tier: 3, exposed: true, y: 80 }
}
const SMELT = { iron_ingot: 'raw_iron' }
const RECIPES = {
  stick: { planks: 2 },
  torch: { coal: 1, stick: 1 },
  door: { planks: 6 },
  crafting_table: { planks: 4 },
  furnace: { stone: 8 },
  chest: { planks: 8 },
  bed: { wool: 3, planks: 3 },
  shield: { planks: 6, iron_ingot: 1 },
  wooden_pickaxe: { planks: 3, stick: 2 },
  stone_pickaxe: { stone: 3, stick: 2 },
  stone_sword: { stone: 2, stick: 1 },
  stone_axe: { stone: 3, stick: 2 },
  iron_pickaxe: { iron_ingot: 3, stick: 2 },
  iron_sword: { iron_ingot: 2, stick: 1 },
  iron_helmet: { iron_ingot: 5 },
  iron_chestplate: { iron_ingot: 8 },
  iron_leggings: { iron_ingot: 7 },
  iron_boots: { iron_ingot: 4 },
  diamond_pickaxe: { diamond: 3, stick: 2 },
  diamond_sword: { diamond: 2, stick: 1 }
}
const TIERS = { wooden: 1, golden: 1, stone: 2, copper: 2, iron: 3, diamond: 4, netherite: 5 }
const TIER_PICK = [null, 'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe']
const PREY = ['cow', 'pig', 'sheep', 'chicken', 'mooshroom']
const RAW_MEAT = /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon|potato)$/
const BAD_FOOD = /^(rotten_flesh|spider_eye|poisonous_potato|pufferfish|suspicious_stew|chorus_fruit|golden_apple|enchanted_golden_apple)$/
const JUNK = /^(dirt|gravel|sand|andesite|diorite|granite|tuff|cobbled_deepslate|cobblestone|.*_sapling|wheat_seeds|rotten_flesh|flint|leaf_litter)$/
const SLOTS = { helmet: 'head', chestplate: 'torso', leggings: 'legs', boots: 'feet' }

class Skills {
  constructor (bot, log) {
    this.bot = bot
    this.log = log
    this.data = bot.registry
    this.bad = new Set() // unreachable blocks
    this.wanted = ['diamond', 'raw_iron'] // what we carry home
    this.target = 0 // how many of it, 0 is a full chest
    this.stations = [] // crafting tables and furnaces placed by the bot
    this.heading = rand(0, Math.PI * 2)
    this.resetAbort()

    const m = new Movements(bot)
    m.canDig = true
    m.allow1by1towers = true
    m.allowParkour = false // jumping over gaps is a needless risk
    m.maxDropDown = 3
    m.scafoldingBlocks = ['dirt', 'cobblestone', 'cobbled_deepslate', 'andesite', 'diorite', 'granite', 'tuff']
      .map(n => this.data.itemsByName[n]?.id).filter(Boolean)
    // Never break builds: containers, doors, beds, glass, crafted blocks
    for (const b of this.data.blocksArray) {
      if (/chest|barrel|shulker|_bed$|door|glass|furnace|crafting_table|_planks$|_stairs$|_slab$|fence|bricks|torch|sign|farmland|wool|carpet|anvil|rail|spawner/.test(b.name)) {
        m.blocksCantBreak.add(b.id)
      }
    }
    // Never expose lava or touch anything near home
    this.building = null // the plan while building: walls are not a shortcut, scaffolding is fine
    m.exclusionAreasBreak.push(b => this.nearLava(b.position) || this.nearHome(b.position, 14) || this.inhabited(b.position, 10) || this.building?.has(b.position.toString()) ? 100 : 0)
    m.exclusionAreasPlace.push(b => (this.building ? this.building.has(b.position.toString()) : this.nearHome(b.position, 14)) ? 100 : 0)
    // Wooden doors are passable for the pathfinder; useDoors opens them
    const getBlock = m.getBlock.bind(m)
    m.getBlock = (pos, dx, dy, dz) => {
      const b = getBlock(pos, dx, dy, dz)
      if (b?.name && this.isDoor(b)) {
        b.physical = false
        b.safe = true
      }
      return b
    }
    // Go through doors straight only: diagonally the bot gets stuck on the frame
    const diagonal = m.getMoveDiagonal.bind(m)
    m.getMoveDiagonal = (node, dir, neighbors) => {
      const door = (x, y, z) => { const b = getBlock(node, x, y, z); return !!b?.name && this.isDoor(b) }
      if (door(0, 0, 0) || [-1, 0, 1].some(y => door(dir.x, y, dir.z) || door(dir.x, y, 0) || door(0, y, dir.z))) return
      diagonal(node, dir, neighbors)
    }
    this.opened = new Map() // doors opened by the bot
    this.doorBusy = 0
    bot.on('physicsTick', () => this.useDoors())
    m.liquidCost = 6 // prefer dry routes
    // For the pathfinder seaweed is air, so it tries to walk through it and gets stuck
    for (const n of ['kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'bubble_column']) {
      if (this.data.blocksByName[n]) m.liquids.add(this.data.blocksByName[n].id)
    }
    this.moves = m
    bot.pathfinder.setMovements(m)
    bot.pathfinder.thinkTimeout = 8000
    // The pathfinder wants to stand on top of an open door. We only want to walk through it
    bot.on('path_update', ({ path }) => {
      for (const node of path) {
        for (const dy of [-1, 0]) {
          const b = bot.blockAt(new Vec3(node.x, node.y + dy, node.z).floored(), false)
          if (!b || !this.isDoor(b) || b.getProperties().half !== 'lower') continue
          node.x = b.position.x + 0.5
          node.y = b.position.y
          node.z = b.position.z + 0.5
          break
        }
      }
    })
  }

  isDoor (b) { return b.name.endsWith('_door') && b.name !== 'iron_door' }

  // Open a closed door on the way and close it behind
  useDoors () {
    const { bot } = this
    if (Date.now() < this.doorBusy || !bot.entity) return
    const pos = bot.entity.position
    const use = b => {
      this.doorBusy = Date.now() + 500
      bot.activateBlock(b).catch(() => {})
    }
    const isOpen = b => String(b.getProperties().open) === 'true'
    for (const [key, p] of this.opened) {
      const d = pos.distanceTo(p.offset(0.5, 0, 0.5))
      if (d < 1.4) continue
      const b = d < 4 && bot.blockAt(p)
      this.opened.delete(key)
      if (b && this.isDoor(b) && isOpen(b)) return use(b)
    }
    if (!bot.pathfinder.isMoving()) return
    const me = pos.floored()
    for (const [x, z] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const b = bot.blockAt(me.offset(x, 0, z))
      if (!b || !this.isDoor(b) || isOpen(b)) continue
      // Only when walking towards the door, not past it
      const yaw = bot.entity.yaw
      if ((x || z) && -Math.sin(yaw) * x - Math.cos(yaw) * z < 0.5) continue
      this.opened.set(b.position.toString(), b.position)
      return use(b)
    }
  }

  nearLava (p) {
    return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]
      .some(([x, y, z]) => this.bot.blockAt(p.offset(x, y, z), false)?.name === 'lava')
  }

  nearWater (p) {
    return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]]
      .some(([x, y, z]) => /^(water|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/.test(this.bot.blockAt(p.offset(x, y, z), false)?.name))
  }

  headUnderWater () {
    const b = this.bot.blockAt(this.bot.entity.position.offset(0, 1.62, 0), false)
    return !!b && (WET.test(b.name) || !!b.isWaterlogged)
  }

  // The solid block around our head, if gravel has buried us
  buriedIn () {
    const b = this.bot.blockAt(this.bot.entity.position.offset(0, 1.62, 0), false)
    return b && b.boundingBox === 'block' && b.diggable && b.shapes.length === 1 && b.shapes[0][4] === 1 && !/glass|leaves|bed$|door$/.test(b.name) ? b : null
  }

  async digOut () {
    const { bot } = this
    for (let i = 0; i < 12; i++) {
      const block = this.buriedIn()
      if (!block) return
      this.log(`buried in ${block.name}, digging out`)
      const tool = bot.pathfinder.bestHarvestTool(block)
      if (tool) await this.guard(bot.equip(tool, 'hand'))
      await this.guard(bot.dig(block, true), 15000)
      await this.wait(150)
    }
  }

  // The shortest swim to a place where the head is in the air, as a list of cells
  wayToAir () {
    const start = this.bot.entity.position.floored()
    const at = p => this.bot.blockAt(p, false)
    const open = p => { const b = at(p); return b && b.boundingBox === 'empty' && b.name !== 'lava' }
    const queue = [[start, null]]
    const seen = new Set([start.toString()])
    for (let i = 0; i < queue.length && i < 6000; i++) {
      const [p] = queue[i]
      const head = p.offset(0, 1, 0)
      if (/^(air|cave_air)$/.test(at(head)?.name)) {
        const way = []
        for (let step = queue[i]; step[1]; step = step[1]) way.unshift(step[0])
        return way
      }
      for (const [x, y, z] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
        const next = p.offset(x, y, z)
        if (seen.has(next.toString()) || !open(next) || !open(next.offset(0, 1, 0))) continue
        seen.add(next.toString())
        queue.push([next, queue[i]])
      }
    }
    return null
  }

  // Low on oxygen: swim to the nearest air, or dig up if there is no way
  async surface () {
    this.log('running out of air, swimming to the nearest air')
    const { bot } = this
    const end = Date.now() + 25000
    try {
      while (this.headUnderWater() && Date.now() < end) {
        const way = this.wayToAir()
        if (way?.length) {
          // Corners catch us on a diagonal: first the middle of the passage, then along it
          const p = bot.entity.position
          const here = p.floored().offset(0.5, 0, 0.5)
          const next = way[0].offset(0.5, 0, 0.5)
          let to = next
          if (next.x !== here.x && Math.abs(here.z - p.z) > 0.15) to = new Vec3(p.x, 0, here.z)
          else if (next.z !== here.z && Math.abs(here.x - p.x) > 0.15) to = new Vec3(here.x, 0, p.z)
          const flat = Math.hypot(to.x - p.x, to.z - p.z)
          if (flat > 0.1) await this.guard(bot.look(Math.atan2(p.x - to.x, p.z - to.z), 0, true))
          bot.setControlState('forward', flat > 0.1)
          bot.setControlState('jump', next.y >= here.y)
          bot.setControlState('sneak', next.y < here.y)
        } else {
          bot.setControlState('jump', true)
          const above = bot.blockAt(bot.entity.position.floored().offset(0, 2, 0))
          if (above?.boundingBox === 'block' && above.diggable && !this.nearHome(above.position, 14) && !this.inhabited(above.position, 10)) {
            await this.guard(bot.dig(above, true), 15000).catch(e => { if (e instanceof Aborted) throw e })
          }
        }
        await this.wait(120)
      }
      // Hold on to the surface until the lungs are full
      bot.setControlState('forward', false)
      bot.setControlState('sneak', false)
      bot.setControlState('jump', true)
      await this.wait(1500)
    } finally {
      bot.clearControlStates()
    }
  }

  // Somebody lives where there are beds and doors, even if we do not know whose home it is
  inhabited (p, radius) {
    if (Date.now() - (this.housesAt || 0) > 3000) {
      this.housesAt = Date.now()
      const ids = this.data.blocksArray.filter(b => /(_bed|_door)$/.test(b.name)).map(b => b.id)
      this.houses = this.bot.findBlocks({ matching: ids, maxDistance: 64, count: 60 })
    }
    return this.houses.some(h => Math.hypot(p.x - h.x, p.z - h.z) < radius && p.y - h.y < 12 && h.y - p.y < 20)
  }

  nearHome (p, radius) {
    return !!this.home && Math.hypot(p.x - this.home.x, p.z - this.home.z) < radius &&
      p.y - this.home.y < 25 && this.home.y - p.y < 35 // nobody wants a mine under the bedroom
  }

  homeDistance () {
    const p = this.bot.entity.position
    return this.home ? Math.hypot(p.x - this.home.x, p.z - this.home.z) : Infinity
  }

  // ---------- interruption ----------
  resetAbort () {
    this.abortPromise = new Promise((resolve, reject) => { this.abortReject = reject })
    this.abortPromise.catch(() => {})
  }

  abort (why) {
    this.abortReject(new Aborted(why))
    this.halt()
  }

  halt () {
    this.bot.pathfinder.setGoal(null)
    this.bot.clearControlStates()
    try { this.bot.stopDigging() } catch {}
    if (this.bot.currentWindow) this.bot.closeWindow(this.bot.currentWindow)
  }

  guard (promise, ms = 30000) {
    promise.catch(() => {})
    let timer
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms)
    })
    return Promise.race([promise, this.abortPromise, timeout]).finally(() => clearTimeout(timer))
  }

  wait (ms) { return this.guard(sleep(ms), ms + 5000) }
  pause () { return this.wait(rand(150, 600)) }

  // ---------- inventory ----------
  items (want) { return this.bot.inventory.items().filter(i => matches(i.name, want)) }

  // Crafting needs identical items, so count the most plentiful kind
  count (want) {
    const by = {}
    for (const i of this.items(want)) by[i.name] = (by[i.name] || 0) + i.count
    const all = Object.values(by)
    if (!all.length) return 0
    return want === 'log' || want === 'coal' ? all.reduce((a, b) => a + b) : Math.max(...all)
  }

  tier (kind) {
    return Math.max(0, ...this.bot.inventory.items()
      .filter(i => i.name.endsWith('_' + kind)).map(i => TIERS[i.name.split('_')[0]] || 0))
  }

  foodItems () {
    return this.bot.inventory.items()
      .filter(i => this.data.foodsByName[i.name] && !BAD_FOOD.test(i.name))
      .sort((a, b) => this.data.foodsByName[b.name].foodPoints - this.data.foodsByName[a.name].foodPoints)
  }

  foodCount () { return this.foodItems().reduce((s, i) => s + i.count, 0) }

  async eat () {
    let food = this.foodItems()[0]
    if (!food && this.bot.food <= 4) food = this.items('rotten_flesh')[0]
    if (!food || this.bot.food >= 20) return false
    await this.guard(this.bot.equip(food, 'hand'))
    await this.guard(this.bot.consume(), 5000)
    this.log(`ate ${food.name}, food ${this.bot.food}`)
    return true
  }

  async equipWeapon () {
    const score = i => {
      const [mat, kind] = i.name.split('_')
      return kind === 'sword' ? 10 + TIERS[mat] : kind === 'axe' ? 5 + TIERS[mat] : 0
    }
    const best = this.bot.inventory.items().filter(i => score(i) > 0).sort((a, b) => score(b) - score(a))[0]
    if (best && this.bot.heldItem?.name !== best.name) await this.guard(this.bot.equip(best, 'hand'))
  }

  async equipArmor () {
    for (const [kind, dest] of Object.entries(SLOTS)) {
      const worn = this.bot.inventory.slots[this.bot.getEquipmentDestSlot(dest)]
      if (worn) continue
      const item = this.bot.inventory.items().find(i => i.name.endsWith('_' + kind))
      if (item) await this.guard(this.bot.equip(item, dest))
    }
    const offhand = this.bot.inventory.slots[this.bot.getEquipmentDestSlot('off-hand')]
    const shield = this.items('shield')[0]
    if (shield && !offhand) await this.guard(this.bot.equip(shield, 'off-hand'))
  }

  hasArmor (kind) {
    const worn = this.bot.inventory.slots[this.bot.getEquipmentDestSlot(SLOTS[kind])]
    return !!worn || this.bot.inventory.items().some(i => i.name.endsWith('_' + kind))
  }

  async dropJunk () {
    if (this.bot.inventory.emptySlotCount() > 5) return
    const seen = {}
    for (const i of this.bot.inventory.items()) {
      if (!JUNK.test(i.name) || (this.keep && matches(i.name, this.keep))) continue
      seen[i.name] = (seen[i.name] || 0) + 1
      // Keep one stack of stone for tools and bridges
      if (/^cobble/.test(i.name) && seen[i.name] === 1) continue
      await this.guard(this.bot.tossStack(i))
      await this.pause()
    }
  }

  // ---------- movement ----------
  async goto (goal, ms = 60000) {
    let last = this.bot.entity.position.clone()
    let moved = Date.now()
    let stuck = false
    const watch = setInterval(() => {
      if (!this.bot.entity) return
      if (this.bot.targetDigBlock || this.bot.entity.position.distanceTo(last) > 1.5) {
        last = this.bot.entity.position.clone()
        moved = Date.now()
      } else if (Date.now() - moved > 15000 && !stuck) {
        stuck = true
        this.bot.pathfinder.setGoal(null) // makes goto below fail
      }
    }, 1000)
    try {
      await this.guard(this.bot.pathfinder.goto(goal), ms)
    } catch (e) {
      if (e instanceof Aborted) throw e
      this.halt()
      if (stuck) await this.wriggle()
      throw stuck ? new Error('got stuck on the way') : e
    } finally {
      clearInterval(watch)
    }
  }

  // Swim or hop a little to the side to get free
  async wriggle () {
    const { bot } = this
    this.log(`stuck at ${bot.entity.position.floored()}, wriggling out`)
    try {
      await this.guard(bot.look(rand(-Math.PI, Math.PI), 0, true))
      bot.setControlState('jump', true)
      bot.setControlState('forward', true)
      await this.wait(2500)
    } finally {
      bot.clearControlStates()
    }
  }

  // Is there open water on top at these coordinates? Unknown places count as land
  sea (x, z) {
    const { minY, height } = this.bot.game
    for (let y = minY + height - 1; y > minY; y--) {
      const b = this.bot.blockAt(new Vec3(x, y, z), false)
      if (!b) return false
      if (!/^(air|cave_air|void_air)$/.test(b.name)) return /^(water|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column|lily_pad)$/.test(b.name)
    }
    return false
  }

  // Turn the heading towards land, as little as possible
  avoidSea (p, dist) {
    const wet = a => [0.35, 0.7, 1].filter(k => this.sea(Math.round(p.x + Math.cos(a) * dist * k), Math.round(p.z + Math.sin(a) * dist * k))).length
    const turns = [0, 0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2, 2.5, -2.5, Math.PI]
    let best = 0
    for (const t of turns) if (wet(this.heading + t) < wet(this.heading + best)) best = t
    this.heading += best
  }

  near (pos, r = 1, ms) { return this.goto(new goals.GoalNear(pos.x, pos.y, pos.z, r), ms) }

  surfaceY (x, z) {
    const top = this.bot.game.minY + this.bot.game.height - 1
    for (let y = top; y > this.bot.game.minY; y--) {
      const b = this.bot.blockAt(new Vec3(x, y, z), false)
      if (b && b.boundingBox === 'block' && !/leaves|log/.test(b.name)) return y + 1
    }
    return null
  }

  underground () {
    const p = this.bot.entity.position.floored()
    const top = this.surfaceY(p.x, p.z)
    return top !== null && p.y < top - 4
  }

  // Returns false if we are as high as it gets: it must be a roof
  async climb () {
    const p = this.bot.entity.position.clone()
    const y = this.surfaceY(Math.floor(p.x), Math.floor(p.z))
    this.log('climbing to the surface')
    await this.goto(new goals.GoalNear(p.x, y, p.z, 2), 180000)
    return this.bot.entity.position.distanceTo(p) > 2
  }

  async explore (dist = 48) {
    const p = this.bot.entity.position
    if (this.underground() && await this.climb()) return
    this.heading += rand(-0.4, 0.4)
    this.avoidSea(p, dist)
    const x = Math.round(p.x + Math.cos(this.heading) * dist)
    const z = Math.round(p.z + Math.sin(this.heading) * dist)
    this.log(`exploring towards ${x}, ${z}`)
    try {
      await this.goto(new goals.GoalNearXZ(x, z, 5), 60000)
    } catch (e) {
      if (e instanceof Aborted) throw e
      this.heading += rand(1, 2.5) // blocked, turn away
      await this.wait(1500)
    }
  }

  // A long way in short steps: the pathfinder gives up on distant goals
  async travel (to) {
    for (let fails = 0; ;) {
      const p = this.bot.entity.position.clone()
      const d = Math.hypot(to.x - p.x, to.z - p.z)
      if (d < 40) return this.near(to, 2, 120000)
      try {
        await this.goto(new goals.GoalNearXZ(p.x + (to.x - p.x) * 32 / d, p.z + (to.z - p.z) * 32 / d, 5), 60000)
      } catch (e) {
        if (e instanceof Aborted) throw e
      }
      if (this.bot.entity.position.distanceTo(p) < 5 && ++fails > 3) throw new Error('cannot get there')
    }
  }

  async goHome () {
    const h = this.home
    let fails = 0
    while (this.homeDistance() > 40 || (this.underground() && this.bot.entity.position.y < h.y - 6)) {
      const p = this.bot.entity.position.clone()
      try {
        if (!(this.underground() && p.y < h.y - 6 && await this.climb())) {
          const d = this.homeDistance()
          const k = Math.min(1, 48 / d)
          this.log(`walking home, blocks left: ${Math.round(d)}`)
          await this.goto(new goals.GoalNearXZ(p.x + (h.x - p.x) * k, p.z + (h.z - p.z) * k, 5), 90000)
        }
      } catch (e) {
        if (e instanceof Aborted) throw e
      }
      if (this.bot.entity.position.distanceTo(p) < 5) {
        if (++fails > 5) throw new Error('cannot reach home')
        // Walk around the obstacle
        const side = this.bot.entity.position.offset(rand(-20, 20), 0, rand(-20, 20))
        await this.goto(new goals.GoalNearXZ(side.x, side.z, 4), 30000).catch(e => { if (e instanceof Aborted) throw e })
      }
    }
    for (let i = 0; this.bot.entity.position.distanceTo(h) > 3.5; i++) {
      try { await this.near(h, 2, 90000) } catch (e) {
        if (e instanceof Aborted || i > 1) throw e // doors and stairs sometimes need a second try
      }
    }
  }

  // ---------- gathering ----------
  exposed (pos) {
    return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => {
      const b = this.bot.blockAt(pos.offset(x, y, z), false)
      return b && /^(air|cave_air)$/.test(b.name)
    })
  }

  // A log is a tree only if there are leaves on top. Otherwise it is somebody's wall
  natural (pos) {
    const log = b => b && GROUPS.log.test(b.name)
    if (!log(this.bot.blockAt(pos, false))) return true
    let top = pos
    for (let i = 0; i < 30 && log(this.bot.blockAt(top.offset(0, 1, 0), false)); i++) top = top.offset(0, 1, 0)
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) for (let y = 0; y <= 1; y++) {
      if (/_leaves$|wart_block$/.test(this.bot.blockAt(top.offset(x, y, z), false)?.name)) return true
    }
    return false
  }

  findBlock (regex, { exposed = false, distance = 48, gather = false } = {}) {
    const ids = this.data.blocksArray.filter(b => regex.test(b.name)).map(b => b.id)
    const found = this.bot.findBlocks({ matching: ids, maxDistance: distance, count: 64 })
      .filter(p => !this.bad.has(p.toString()) && (!exposed || this.exposed(p)) &&
        (!gather || (this.natural(p) && !this.nearHome(p, 30) && !this.inhabited(p, 20) && !this.nearLava(p) && !this.nearWater(p))))
    return found.length ? this.bot.blockAt(found[0]) : null
  }

  async dig (block) {
    const tool = this.bot.pathfinder.bestHarvestTool(block)
    if (tool) await this.guard(this.bot.equip(tool, 'hand'))
    await this.guard(this.bot.dig(block), 40000)
  }

  async mineBlock (block) {
    const pos = block.position
    try {
      await this.goto(new goals.GoalLookAtBlock(pos, this.bot.world, { reach: 4 }), 45000)
      const now = this.bot.blockAt(pos)
      if (now && now.type === block.type) {
        await this.dig(now)
        stats.mined(now.name.replace('deepslate_', ''))
      }
    } catch (e) {
      if (e instanceof Aborted) throw e
      this.bad.add(pos.toString())
      return false
    }
    await this.pickup(pos)
    return true
  }

  async pickup (pos, radius = 5) {
    await this.wait(350)
    const drops = Object.values(this.bot.entities)
      .filter(e => e.name === 'item' && e.position.distanceTo(pos) < radius)
      .slice(0, 6)
    for (const d of drops) {
      if (!d.isValid) continue
      try { await this.near(d.position, 0.5, 8000) } catch (e) { if (e instanceof Aborted) throw e }
    }
  }

  async gather (want, n) {
    const src = GATHER[want]
    if (this.tier('pickaxe') < src.tier) await this.obtain(TIER_PICK[src.tier], 1)
    let misses = 0
    while (this.count(want) < n) {
      await this.dropJunk()
      if (this.tier('pickaxe') < src.tier) await this.obtain(TIER_PICK[src.tier], 1)
      const block = this.findBlock(src.blocks, { exposed: src.exposed, gather: true })
      if (block) {
        this.log(`mining ${block.name} at ${block.position} (${this.count(want)}/${n})`)
        if (await this.mineBlock(block)) { misses = 0; continue }
      } else if (src.y !== undefined) {
        await this.tunnel(src.y)
      } else {
        await this.explore()
      }
      if (++misses > 25) throw new Error(`could not find ${want}`)
    }
  }

  // One mining step: the nearest wanted ore, otherwise tunnel at the level of the first one
  async mineOres (wanted) {
    await this.dropJunk()
    if (this.tier('pickaxe') < 3) await this.obtain('iron_pickaxe', 1)
    const regex = new RegExp(wanted.map(w => GATHER[w].blocks.source).join('|'))
    const block = this.findBlock(regex, { exposed: true, gather: true, distance: 32 })
    if (!block) return this.tunnel(GATHER[wanted[0]].y)
    this.log(`mining ${block.name} | ${wanted.map(w => `${w} ${this.count(w)}`).join(', ')}`)
    await this.mineBlock(block)
  }

  // Descend to the level and dig a straight tunnel; ore shows up in the walls
  async tunnel (y) {
    const p = this.bot.entity.position.floored()
    // Start the mine away from home
    if (this.homeDistance() < 40 && p.y > this.home.y - 12) {
      this.log('moving away so as not to dig under home')
      const ang = rand(0, Math.PI * 2)
      await this.goto(new goals.GoalNearXZ(this.home.x + Math.cos(ang) * 50, this.home.z + Math.sin(ang) * 50, 4), 60000)
      return
    }
    // A mine starts on dry land
    if (this.bot.entity.isInWater || (!this.underground() && this.sea(p.x, p.z))) return this.explore(32)
    const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]]
    const pick = Math.floor(rand(0, 4))
    this.tunnelDir ??= dirs[pick]
    // While shallow, do not dig under the sea
    if (p.y > 40 && this.sea(p.x + this.tunnelDir[0] * 12, p.z + this.tunnelDir[1] * 12)) {
      this.tunnelDir = dirs.find(([x, z]) => !this.sea(p.x + x * 12, p.z + z * 12)) || this.tunnelDir
    }
    // Stay within reach of home
    if (this.home && this.homeDistance() > 150) {
      const hx = this.home.x - p.x
      const hz = this.home.z - p.z
      this.tunnelDir = Math.abs(hx) > Math.abs(hz) ? dirs[hx > 0 ? 0 : 2] : dirs[hz > 0 ? 1 : 3]
    }
    const [dx, dz] = this.tunnelDir
    const down = p.y > y + 3
    const target = down ? p.offset(dx * 8, -8, dz * 8) : p.offset(dx * 10, 0, dz * 10)
    if (down && target.y < y) target.y = y
    this.log(down ? `descending, level ${p.y} → ${target.y}` : `tunnelling at level ${p.y}`)
    try {
      await this.goto(new goals.GoalNear(target.x, target.y, target.z, 1), 120000)
    } catch (e) {
      if (e instanceof Aborted) throw e
      this.tunnelDir = dirs[(dirs.indexOf(this.tunnelDir) + 1) % 4]
    }
  }

  // ---------- crafting ----------
  async obtain (want, n = 1) {
    if (this.count(want) >= n) return
    if (GATHER[want]) return this.gather(want, n)
    if (SMELT[want]) {
      const need = n - this.count(want)
      await this.obtain(SMELT[want], need)
      return this.smelt(SMELT[want], need)
    }
    if (want === 'planks') {
      while (this.count('planks') < n) {
        if (!this.count('log')) await this.gather('log', Math.max(4, Math.ceil(n / 4)))
        const have = this.items('planks').map(i => i.name.replace('_planks', ''))
        const logs = this.items('log')
        const l = logs.find(i => have.includes(i.name.replace(/_(log|stem)$/, ''))) || logs[0]
        await this.craft(l.name.replace(/_(log|stem)$/, '_planks'), null)
      }
      return
    }
    if (want === 'wool') return this.hunt(['sheep'], () => this.count('wool') >= n)
    const recipe = RECIPES[want]
    if (!recipe) throw new Error(`do not know how to get ${want}`)

    let tries = 0
    while (this.count(want) < n) {
      if (++tries > 12) throw new Error(`cannot craft ${want}`)
      // Making one ingredient may consume another, so check them in a loop
      for (let i = 0; i < 5; i++) {
        const missing = Object.entries(recipe).find(([ing, c]) => this.count(ing) < c)
        if (!missing) break
        await this.obtain(missing[0], missing[1])
      }
      const small = ['stick', 'crafting_table', 'torch'].includes(want)
      const table = small ? null : await this.station('crafting_table')
      if (Object.entries(recipe).some(([ing, c]) => this.count(ing) < c)) continue
      let name = want
      if (want === 'bed') {
        const by = {}
        for (const i of this.items('wool')) by[i.name] = (by[i.name] || 0) + i.count
        name = Object.keys(by).find(k => by[k] >= 3).replace('_wool', '_bed')
      }
      if (want === 'door') { // all planks must be of one wood
        const by = {}
        for (const i of this.items('planks')) by[i.name] = (by[i.name] || 0) + i.count
        const wood = Object.keys(by).find(k => by[k] >= 6)
        if (!wood) { await this.obtain('planks', this.count('planks') + 4); continue }
        name = wood.replace('_planks', '_door')
      }
      await this.craft(name, table)
    }
  }

  async craft (name, table) {
    const id = this.data.itemsByName[name].id
    const recipe = this.bot.recipesFor(id, null, 1, table)[0]
    if (!recipe) throw new Error(`no recipe or materials for ${name}`)
    await this.pause()
    const before = this.items(name).reduce((n, i) => n + i.count, 0)
    this.untidy = true
    await this.guard(this.bot.craft(recipe, 1, table || undefined), 15000)
    this.untidy = false
    this.log(`crafted ${name}`)
    // The result may arrive a moment later: count too early and we go looking for more
    for (let i = 0; i < 20; i++) {
      await this.wait(100)
      if (i > 1 && this.items(name).reduce((n, i) => n + i.count, 0) > before) break
    }
  }

  // An interrupted craft leaves ingredients in the grid. Closing the inventory returns them
  async tidyUp () {
    await this.wait(600)
    this.bot._client.write('close_window', { windowId: 0 })
    await this.wait(300)
    this.untidy = false
  }

  // Find a crafting table/furnace nearby or place one
  async station (name) {
    let block = this.findBlock(new RegExp(`^${name}$`), { distance: 20 })
    if (block) {
      try {
        await this.near(block.position, 2, 20000)
        return this.bot.blockAt(block.position)
      } catch (e) {
        if (e instanceof Aborted) throw e
        this.bad.add(block.position.toString())
      }
    }
    await this.obtain(name, 1)
    block = await this.place(name)
    this.stations.push(block.position)
    if (name === 'furnace') stats.addFurnace(block.position)
    return block
  }

  // The server sometimes refuses a placement, so try other spots
  async place (name) {
    const tried = new Set()
    for (let i = 0; ; i++) {
      try {
        return await this.placeOnce(name, tried)
      } catch (e) {
        if (e instanceof Aborted || i >= 4) throw e
        await this.wait(400)
      }
    }
  }

  async placeOnce (name, tried) {
    const solid = b => b && b.boundingBox === 'block'
    const free = b => b && /^(air|cave_air|short_grass|grass|snow|leaf_litter)$/.test(b.name)
    const spot = () => {
      const me = this.bot.entity.position.floored()
      const pos = this.bot.entity.position
      // A block cannot go where the bot itself stands (it is 0.6 wide)
      const overlaps = p => Math.abs(p.x + 0.5 - pos.x) < 0.82 && Math.abs(p.z + 0.5 - pos.z) < 0.82
      for (let r = 1; r <= 3; r++) {
        for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) for (const y of [0, 1, -1]) {
          const p = me.offset(x, y, z)
          if (overlaps(p) || tried.has(p.toString())) continue
          const ground = this.bot.blockAt(p.offset(0, -1, 0))
          if (free(this.bot.blockAt(p)) && solid(ground) && this.bot.canSeeBlock(ground)) return ground
        }
      }
    }
    let ground = spot()
    if (!ground) { // cramped: dig a niche in the wall
      const me = this.bot.entity.position.floored()
      for (const [x, z] of this.nearHome(me, 14) || this.inhabited(me, 10) ? [] : [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const side = this.bot.blockAt(me.offset(x, 0, z))
        if (tried.has(me.offset(x, 0, z).toString())) continue
        if (solid(side) && solid(this.bot.blockAt(me.offset(x, -1, z)))) {
          await this.dig(side)
          ground = this.bot.blockAt(me.offset(x, -1, z))
          break
        }
      }
    }
    if (!ground) throw new Error(`no room to place ${name}`)
    const at = ground.position.offset(0, 1, 0)
    tried.add(at.toString())
    const inWay = this.bot.blockAt(at)
    if (!/air$/.test(inWay.name)) await this.dig(inWay)
    await this.guard(this.bot.equip(this.items(name)[0], 'hand'))
    await this.guard(this.bot.placeBlock(ground, new Vec3(0, 1, 0)), 8000)
    await this.wait(250)
    const placed = this.bot.blockAt(at)
    if (!matches(placed.name, name)) throw new Error(`${name} was not placed`)
    return placed
  }

  // Take our own crafting table and furnace along
  async packStations () {
    const mine = this.stations
    this.stations = []
    for (const pos of mine) {
      const b = this.bot.blockAt(pos)
      if (!b || !/^(crafting_table|furnace)$/.test(b.name) || pos.distanceTo(this.bot.entity.position) > 24) continue
      await this.mineBlock(b)
    }
  }

  async smelt (input, n) {
    // Coal smelts 8 items, planks 1.5
    let fuel = 'coal'
    let fuelCount = Math.ceil(n / 8)
    if (this.count('coal') < fuelCount) {
      fuel = 'planks'
      fuelCount = Math.ceil(n / 1.5)
      await this.obtain('planks', fuelCount)
    }
    const block = await this.station('furnace')
    const furnace = await this.guard(this.bot.openFurnace(block))
    if (stats.ownFurnace(block.position)) { // leftovers of our own interrupted smelting
      if (furnace.outputItem()) await this.guard(furnace.takeOutput())
      if (furnace.inputItem()) await this.guard(furnace.takeInput())
    }
    if (furnace.inputItem() || furnace.outputItem()) { // someone else is smelting, leave it
      furnace.close()
      this.bad.add(block.position.toString())
      throw new Error('furnace is in use')
    }
    try {
      const inItem = this.items(input)[0]
      const fuelItem = this.items(fuel).sort((a, b) => b.count - a.count)[0]
      n = Math.min(n, inItem.count)
      this.log(`smelting ${input} ×${n}`)
      if (!furnace.fuelItem()) await this.guard(furnace.putFuel(fuelItem.type, null, Math.min(fuelCount, fuelItem.count)))
      await this.guard(furnace.putInput(inItem.type, null, n))
      const end = Date.now() + n * 10500 + 8000
      while (Date.now() < end && (furnace.outputItem()?.count || 0) < n) await this.wait(1000)
      if (furnace.outputItem()) await this.guard(furnace.takeOutput())
      if (furnace.inputItem()) await this.guard(furnace.takeInput())
    } finally {
      furnace.close()
    }
    await this.wait(300)
  }

  async cookFood () {
    const raw = this.bot.inventory.items().find(i => RAW_MEAT.test(i.name))
    if (raw) await this.smelt(raw.name, Math.min(raw.count, 8))
  }

  // ---------- combat and hunting ----------
  // Attack respecting the cooldown. Returns true if the target died
  async fight (target, { ms = 30000, range = 24, minHealth = 9 } = {}) {
    await this.equipWeapon()
    const end = Date.now() + ms
    const cooldown = /_axe$/.test(this.bot.heldItem?.name || '') ? 1150 : 650
    let last = 0
    this.bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true)
    try {
      while (target.isValid && Date.now() < end) {
        const d = this.bot.entity.position.distanceTo(target.position)
        if (d > range || this.bot.health <= minHealth) return false
        if (d < 3.2 && Date.now() - last > cooldown) {
          await this.guard(this.bot.lookAt(target.position.offset(0, target.height * 0.8, 0)))
          this.bot.attack(target)
          last = Date.now() + rand(0, 120)
        }
        await this.wait(50)
      }
      return !target.isValid
    } finally {
      this.bot.pathfinder.setGoal(null)
    }
  }

  // Run to a point on the opposite side from the enemy
  async flee (from, dist = 20) {
    this.log(`fleeing from ${from.name}`)
    const me = this.bot.entity.position
    const away = Math.atan2(me.z - from.position.z, me.x - from.position.x) + rand(-0.5, 0.5)
    const start = me.clone()
    const goal = new goals.GoalNearXZ(me.x + Math.cos(away) * dist, me.z + Math.sin(away) * dist, 3)
    this.moves.canDig = false // digging while fleeing is too slow
    try {
      await this.goto(goal, 9000)
    } catch (e) {
      if (e instanceof Aborted) throw e
    } finally {
      this.moves.canDig = true
    }
    return this.bot.entity.position.distanceTo(start) > 5 // did we get away
  }

  // Cornered by a creeper: hit, step back, shield, so that it never finishes its fuse
  async fightCreeper (target) {
    const { bot } = this
    await this.equipWeapon()
    const shield = bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')]?.name === 'shield'
    const end = Date.now() + 20000
    let last = 0
    try {
      while (target.isValid && Date.now() < end) {
        const d = bot.entity.position.distanceTo(target.position)
        if (d > 12) return
        await this.guard(bot.lookAt(target.position.offset(0, target.height * 0.7, 0), true))
        if (d < 3.3 && Date.now() - last > 650) {
          if (shield) bot.deactivateItem()
          bot.attack(target)
          last = Date.now()
        } else if (shield && d < 5) bot.activateItem(true)
        bot.setControlState('back', d < 4.5)
        await this.wait(100)
      }
    } finally {
      bot.clearControlStates()
      if (shield) bot.deactivateItem()
    }
  }

  async hunt (kinds, done) {
    let misses = 0
    while (!done()) {
      if (this.bot.food < 14 && this.foodCount()) return // eat first
      const prey = this.bot.nearestEntity(e => kinds.includes(e.name) && !this.bad.has(e.id) &&
        !e.metadata?.[16] && // leave the babies alone
        e.position.distanceTo(this.bot.entity.position) < 48)
      if (!prey) {
        if (++misses > 12) throw new Error('no animals found')
        await this.explore()
        continue
      }
      this.log(`hunting: ${prey.name}`)
      const pos = prey.position
      if (await this.fight(prey, { ms: 45000, range: 64, minHealth: 0 })) await this.pickup(pos.clone())
      else this.bad.add(prey.id)
    }
  }

  // ---------- chest ----------
  chestBlock () {
    const isChest = b => b && /^(chest|barrel)$/.test(b.name)
    if (this.chest && isChest(this.bot.blockAt(this.chest))) return this.bot.blockAt(this.chest)
    const ids = ['chest', 'barrel'].map(n => this.data.blocksByName[n].id)
    const found = this.bot.findBlocks({ point: this.home, matching: ids, maxDistance: 10, count: 20 })
      .filter(p => !this.bad.has(p.toString()))
    return found.length ? this.bot.blockAt(found[0]) : null
  }

  // Go home to the chest; craft and place one if there is none
  async homeChest () {
    await this.goHome()
    let block = this.chestBlock()
    if (!block) {
      if (!this.count('chest')) {
        await this.obtain('chest', 1)
        await this.packStations()
        await this.goHome()
      }
      block = await this.place('chest')
      this.log(`placed a chest: ${block.position}`)
    }
    this.chest = block.position
    if (this.bot.entity.position.distanceTo(this.chest) > 3.5) await this.near(this.chest, 2, 30000)
    return this.bot.blockAt(this.chest)
  }

  loot () {
    // Keep 3 iron for a spare pickaxe and some wood
    const keep = { raw_iron: 3, log: 6 }
    return Object.fromEntries(this.wanted.map(w => [w, Math.max(0, this.count(w) - (keep[w] || 0))]))
  }

  // Go to the home chest, open it, do the work and remember what is inside
  async withChest (work) {
    const block = await this.homeChest()
    const box = await this.guard(this.bot.openContainer(block), 10000)
    try {
      await this.wait(300)
      return await work(box)
    } finally {
      const items = {}
      for (const i of box.containerItems()) items[i.name] = (items[i.name] || 0) + i.count
      stats.sawChest(items, box.inventoryStart - box.containerItems().length)
      box.close()
    }
  }

  // Store the loot. Returns true once the chest is full of it, or the goal is reached
  async deposit () {
    let full, mine
    await this.withChest(async box => {
      const isLoot = i => this.wanted.some(w => matches(i.name, w)) || i.name === 'iron_ingot'
      const size = box.inventoryStart
      const sum = name => box.containerItems().filter(i => matches(i.name, name)).reduce((n, i) => n + i.count, 0)
      const left = name => (size - box.containerItems().length) * 64 +
        box.containerItems().filter(i => matches(i.name, name)).reduce((n, i) => n + 64 - i.count, 0)
      for (const [want, have] of Object.entries(this.loot())) {
        let rest = Math.min(have, left(want))
        for (const i of this.items(want)) {
          const n = Math.min(rest, i.count)
          if (n <= 0) break
          await this.guard(box.deposit(i.type, null, n), 20000)
          this.log(`stored in chest: ${i.name} ×${n}`)
          rest -= n
          await this.pause()
        }
      }
      this.log(`chest: diamonds ${sum('diamond')}, iron ${sum('raw_iron') + sum('iron_ingot')}, free slots ${size - box.containerItems().length}`)
      full = this.wanted.every(w => left(w) === 0) || (this.target > 0 && sum(this.wanted[0]) >= this.target)
      mine = box.containerItems().some(isLoot)
    })
    if (full && !mine) { // full of other people's things, need another one
      this.bad.add(this.chest.toString())
      this.chest = null
      return false
    }
    return full
  }

  // ---------- night ----------
  // Dig into the ground and seal the top
  async shelter (isNight) {
    this.log('digging in for the night')
    const solid = p => this.bot.blockAt(p)?.boundingBox === 'block'
    const me = this.bot.entity.position.floored()
    const spots = []
    for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) for (let y = -4; y <= 4; y++) {
      const p = me.offset(x, y, z)
      if (!/^(air|short_grass)$/.test(this.bot.blockAt(p)?.name) || this.bot.blockAt(p.offset(0, 1, 0))?.name !== 'air') continue
      // A three-block shaft in solid ground: no water, no caves
      let ok = solid(p.offset(0, -4, 0))
      for (let i = 1; ok && i <= 3; i++) {
        ok = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => solid(p.offset(a, -i, b)))
      }
      if (ok) spots.push(p)
    }
    if (!spots.length) {
      await this.explore(30)
      return
    }
    const start = spots.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0]
    await this.goto(new goals.GoalBlock(start.x, start.y, start.z), 30000)
    for (let i = 1; i <= 3; i++) {
      const b = this.bot.blockAt(start.offset(0, -i, 0))
      const under = this.bot.blockAt(start.offset(0, -i - 1, 0))
      if (!b || b.boundingBox !== 'block' || !under || under.boundingBox !== 'block') throw new Error('bad spot for a shelter')
      await this.dig(b)
      await this.wait(500)
    }
    const block = this.bot.inventory.items().find(i => /^(dirt|cobblestone|cobbled_deepslate)$/.test(i.name))
    const wall = this.bot.blockAt(start.offset(1, -1, 0))
    if (block && wall?.boundingBox === 'block') {
      await this.guard(this.bot.equip(block, 'hand'))
      await this.guard(this.bot.placeBlock(wall, new Vec3(-1, 0, 0)), 8000).catch(e => { if (e instanceof Aborted) throw e })
    }
    while (isNight()) {
      if (this.bot.food < 18) await this.eat()
      await this.wait(3000)
    }
    await this.near(start, 1)
  }
}

const KNOWN = [...Object.keys(GATHER), ...Object.keys(SMELT), 'planks', 'wool', ...Object.keys(RECIPES)]

module.exports = { GATHER, KNOWN, matches, Skills, Aborted, PREY, RAW_MEAT, sleep, rand }
