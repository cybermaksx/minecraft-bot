// Things the bot does on request: chest, farm, torches, guarding, houses, and some nonsense.
const { Vec3 } = require('vec3')
const { Builder } = require('./build')
const { GATHER, PREY, matches, rand } = require('./skills')
const stats = require('./stats')

const ORES = { iron: 'raw_iron', gold: 'raw_gold', copper: 'raw_copper', lapis: 'lapis_lazuli', diamonds: 'diamond', wood: 'log' }
// Never goes into the chest: we need it on the road. The number is how many to keep
const KIT = [[/_(helmet|chestplate|leggings|boots)$|^shield$/, 1], [/_(pickaxe|sword)$/, 1], [/^crafting_table$|^furnace$/, 1],
  [/^(cooked_.*|bread|apple|baked_potato|carrot)$/, 16], [/^torch$/, 32], [/^cobblestone$/, 32], [/^stick$/, 8], [/_log$/, 8]]
const CROPS = { wheat: [7, 'wheat_seeds'], carrots: [7, 'carrot'], potatoes: [7, 'potato'], beetroots: [3, 'beetroot_seeds'] }
// Ground nobody will miss
const NATURE = /^(air|cave_air|grass_block|dirt|coarse_dirt|podzol|sand|sandstone|red_sand|gravel|stone|snow|snow_block|short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|azure_bluet|oxeye_daisy|cornflower|allium|.*_tulip|pink_petals|leaf_litter|brown_mushroom|red_mushroom|clay|andesite|diorite|granite)$/

const ore = word => ORES[word] || word
const list = items => Object.entries(items).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} x${n}`).join(', ')

// ---------- chest ----------
// The worst tools and spare things go, the best ones stay
function extras (s) {
  const left = new Map(KIT.map(k => [k, k[1]]))
  const rank = i => ['netherite', 'diamond', 'iron', 'stone', 'copper', 'golden', 'wooden'].findIndex(t => i.name.startsWith(t))
  const kept = {}
  const out = []
  for (const i of s.bot.inventory.items().sort((a, b) => rank(a) - rank(b))) {
    const kit = KIT.find(([re]) => re.test(i.name))
    // One of each kind of tool, not one tool in total
    const key = kit && kit[1] === 1 ? i.name.split('_').pop() : kit?.[0]
    if (kit && kept[key] === undefined) kept[key] = left.get(kit)
    const stay = kit ? Math.min(kept[key], i.count) : 0
    if (kit) kept[key] -= stay
    if (i.count > stay) out.push({ type: i.type, name: i.name, metadata: i.metadata, count: i.count - stay })
  }
  return out
}

async function store ({ s }) {
  await s.withChest(async box => {
    const moved = {}
    for (const i of extras(s)) {
      try {
        await s.guard(box.deposit(i.type, i.metadata, i.count), 20000)
        moved[i.name] = (moved[i.name] || 0) + i.count
      } catch (e) {
        if (!/full|space|room/i.test(e.message)) throw e
        s.log('the chest is full')
        break
      }
      await s.pause()
    }
    s.log(`stored: ${list(moved) || 'nothing to spare'}`)
  })
}

async function take ({ s }, want, n) {
  await s.withChest(async box => {
    const stock = () => box.containerItems().filter(i => matches(i.name, want))
    const total = () => stock().reduce((sum, i) => sum + i.count, 0)
    const start = total()
    let left = n
    for (let fails = 0; left > 0 && stock().length;) {
      const i = stock()[0]
      try {
        await s.guard(box.withdraw(i.type, i.metadata, Math.min(left, i.count)), 20000)
      } catch (e) {
        // The server may correct the window in the middle of a click: count again and go on
        if (e.constructor.name === 'Aborted' || ++fails > 3) throw e
        await s.wait(500)
      }
      await s.pause()
      left = n - (start - total())
    }
    if (left === n) throw new Error(`no ${want} in the chest`)
    s.log(`took ${want} x${n - left}`)
  })
}

// How many of these did we see in the chest last time
function inChest (want) {
  const items = stats.get().chest?.items || {}
  return Object.entries(items).filter(([name]) => matches(name, want)).reduce((sum, [, n]) => sum + n, 0)
}

// Before going to work, look for it at home
async function fetch (brain, want, n) {
  const { s } = brain
  const need = Math.min(n - s.count(want), inChest(want))
  if (need <= 0 || !s.home || s.homeDistance() > 60) return
  await take(brain, want, need).catch(e => { if (!/no .* in the chest/.test(e.message)) throw e })
}

const FOOD = ['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'bread', 'baked_potato', 'apple', 'carrot', 'beef', 'porkchop', 'mutton']
const foodInChest = () => FOOD.find(f => inChest(f) > 0)

// Nothing to eat: first the chest, then the animals
async function findFood (brain) {
  const { s } = brain
  const food = s.home && s.homeDistance() < 100 && foodInChest()
  if (food) return take(brain, food, 6)
  await s.hunt(PREY, () => s.foodCount() >= 5)
}

function chestReport () {
  const { chest } = stats.get()
  if (!chest) return null
  const minutes = Math.round((Date.now() - chest.at) / 60000)
  return `${list(chest.items) || 'empty'} (seen ${minutes < 1 ? 'just now' : `${minutes} min ago`}, free slots ${chest.free})`
}

// ---------- mining on request ----------
async function mine ({ s }, item, target, n) {
  s.keep = item
  await s.obtain(item, target)
  if (!s.home) return
  await s.withChest(async box => {
    const have = Math.min(n, s.count(item))
    for (const i of s.items(item)) {
      const part = Math.min(i.count, have)
      await s.guard(box.deposit(i.type, i.metadata, part), 20000)
      s.log(`stored in chest: ${i.name} x${part}`)
      if (part >= have) break
    }
  })
}

// ---------- people ----------
async function give ({ s, bot }, player, item, n) {
  const entity = () => {
    const e = bot.players[player]?.entity
    if (!e) throw new Error(`cannot see ${player}`)
    return e
  }
  await s.near(entity().position, 2, 120000)
  let left = Math.min(n, s.count(item))
  const given = left
  await s.guard(bot.lookAt(entity().position.offset(0, 1.2, 0), true))
  while (left > 0) {
    const i = s.items(item)[0]
    const part = Math.min(left, i.count)
    await s.guard(bot.toss(i.type, null, part))
    left -= part
    await s.pause()
  }
  s.log(`gave ${player} ${item} x${given}`)
}

// Runs again and again until another order
async function guard (brain, player, hostile) {
  const { s, bot } = brain
  const center = player ? bot.players[player]?.entity?.position : s.home
  if (!center) return brain.idle(2000)
  const me = bot.entity.position
  const enemy = bot.nearestEntity(e => hostile.has(e.name) && e.position.distanceTo(center) < 18 && Math.abs(e.position.y - me.y) < 6 && brain.canSee(e))
  if (enemy && bot.health > 10) {
    s.log(`guarding: attacking ${enemy.name}`)
    return brain.defend(enemy)
  }
  if (me.distanceTo(center) > (player ? 5 : 12)) return s.near(center, player ? 3 : 4, 60000).catch(e => { if (e.message !== 'got stuck on the way') throw e })
  if (s.foodCount() && bot.food < 16) return s.eat()
  await brain.idle(1500)
}

// ---------- farm ----------
function ripe (s) {
  const { bot } = s
  const ids = Object.keys(CROPS).map(n => bot.registry.blocksByName[n].id)
  // Only the fields next to home: the others have owners
  return bot.findBlocks({ point: s.home || bot.entity.position, matching: ids, maxDistance: 40, count: 200 })
    .map(p => bot.blockAt(p)).filter(b => b && b.getProperties().age >= CROPS[b.name][0])
}

async function farm ({ s, bot }) {
  let done = 0
  for (const crop of ripe(s)) {
    const pos = crop.position
    const [, seed] = CROPS[crop.name]
    try {
      await s.near(pos, 2, 40000)
      await s.guard(bot.dig(bot.blockAt(pos)))
      await s.pickup(pos, 3)
      const soil = bot.blockAt(pos.offset(0, -1, 0))
      if (s.count(seed) && soil?.name === 'farmland') {
        await s.guard(bot.equip(s.items(seed)[0], 'hand'))
        await s.guard(bot.placeBlock(soil, new Vec3(0, 1, 0)), 6000)
      }
      done++
    } catch (e) {
      if (e.constructor.name === 'Aborted') throw e
      s.log(`skipped ${crop.name} at ${pos}: ${e.message}`)
    }
  }
  s.log(`harvested ${done} plants`)
}

// ---------- torches ----------
function darkSpots (s, max) {
  const { bot } = s
  const spots = []
  const c = s.home
  for (let r = 3; r <= 15 && spots.length < max; r += 1) {
    for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) !== r || spots.length >= max) continue
      for (let y = 1; y >= -7; y--) { // the roof stays dark: climbing there costs more than a zombie
        const p = c.offset(x, y, z)
        const ground = bot.blockAt(p.offset(0, -1, 0))
        const here = bot.blockAt(p)
        if (!bot.blockAt(p.offset(0, 1, 0)) || bot.blockAt(p.offset(0, 1, 0)).boundingBox === 'block') continue
        if (!here || !/^(air|cave_air)$/.test(here.name) || !ground || ground.boundingBox !== 'block' || !ground.shapes.some(b => b[4] === 1)) continue
        if (/chest|table|furnace|leaves|glass|bed$/.test(ground.name)) continue
        if (here.light >= 8 || spots.some(q => q.distanceTo(p) < 7)) continue
        spots.push(p)
        break
      }
    }
  }
  return spots
}

async function light (brain) {
  const { s } = brain
  await s.goHome()
  const spots = darkSpots(s, 16)
  if (!spots.length) return s.log('it is bright enough around here')
  await fetch(brain, 'torch', spots.length)
  // One coal makes four torches
  const coal = Math.ceil((spots.length - s.count('torch')) / 4)
  if (coal > 0) {
    await fetch(brain, 'coal', coal)
    // Go to the mine only when there is nothing to place at all
    if (!s.count('coal') && !s.count('torch')) await s.obtain('coal', coal)
    const enough = Math.min(spots.length, s.count('torch') + s.count('coal') * 4)
    if (enough > s.count('torch')) await s.obtain('torch', enough)
    await s.goHome()
  }
  spots.length = Math.min(spots.length, s.count('torch'))
  s.log(`placing ${spots.length} torches`)
  const builder = new Builder(s, spots.map(p => ({ item: 'torch', from: [p.x, p.y, p.z] })))
  let done = 0
  for (const cell of builder.plan.values()) {
    try {
      await builder.put(cell, 15000)
      done++
    } catch (e) {
      if (e.constructor.name === 'Aborted') throw e // the spots are found again after a fight, lit ones drop out
    }
  }
  s.log(`placed ${done} torches out of ${spots.length}`)
}

// ---------- house ----------
function site (s, size) {
  const { bot } = s
  const me = bot.entity.position.floored()
  const ground = (x, z) => {
    for (let y = me.y + 10; y > me.y - 12; y--) {
      const b = bot.blockAt(new Vec3(x, y, z), false)
      if (!b) return null
      if (b.boundingBox === 'block' || /water|lava|kelp|seagrass/.test(b.name)) return NATURE.test(b.name) ? y : null
      if (!NATURE.test(b.name)) return null
    }
    return null
  }
  const fits = (x0, z0) => {
    const ys = []
    for (let x = x0 - 1; x <= x0 + size; x++) for (let z = z0 - 1; z <= z0 + size; z++) {
      const y = ground(x, z)
      if (y === null || (ys.length && Math.abs(y - ys[0]) > 1)) return null
      ys.push(y)
    }
    return ys.sort((a, b) => a - b)[ys.length >> 1]
  }
  for (let r = 4; r < 40; r += 2) {
    for (let x = -r; x <= r; x += 2) for (let z = -r; z <= r; z += 2) {
      if (Math.max(Math.abs(x), Math.abs(z)) !== r) continue
      const y = fits(me.x + x, me.z + z)
      const p = y !== null && new Vec3(me.x + x, y, me.z + z)
      if (p && !(s.home && s.nearHome(p, 12)) && !s.inhabited(p, 14)) return p
    }
  }
  return null
}

function blueprint (p, n) {
  const e = n - 1
  const box = (item, x1, y1, z1, x2, y2, z2, more) => ({ item, from: [p.x + x1, p.y + y1, p.z + z1], to: [p.x + x2, p.y + y2, p.z + z2], ...more })
  const m = e >> 1
  return [
    box('planks', 0, 0, 0, e, 0, e),
    box('planks', 0, 1, 0, e, 3, e, { hollow: true }),
    box('air', 1, 1, 1, e - 1, 3, e - 1),
    box('planks', 0, 4, 0, e, 4, e),
    box('air', m, 2, e, m, 2, e), // a window for those who have no glass
    box('air', m, 2, 0, m, 2, 0),
    box('door', m, 1, 0, m, 1, 0, { facing: 'south' }),
    box('torch', 1, 1, 1, 1, 1, 1)
  ]
}

// The place is chosen once: an interrupted build goes on where it stopped
function house (brain, size) {
  let place
  return async () => {
    const { s, bot } = brain
    place ??= site(s, size)
    if (!place) throw new Error('no flat empty place within 40 blocks, take me somewhere else')
    const plan = blueprint(place, size)
    const builder = new Builder(s, plan)
    const near = bot.entity.position.distanceTo(place) < 40
    const need = near ? Object.fromEntries(builder.missing()) : {}
    s.log(`house ${size}x${size} at ${place}${Object.keys(need).length ? `, need ${list(need)}` : ''}`)
    for (const item of ['door', 'torch', 'planks']) {
      if (!need[item]) continue
      const goal = s.count(item) + need[item]
      await fetch(brain, item, goal)
      if (item === 'torch' && s.count(item) < goal) await fetch(brain, 'coal', 1)
      if (item === 'planks') await fetch(brain, 'log', Math.ceil((goal - s.count(item)) / 4))
      await s.obtain(item, goal)
    }
    await builder.run()
    s.log(`the house is ready at ${place}`)
  }
}

// ---------- nonsense ----------
async function dance ({ s, bot }) {
  const end = Date.now() + 8000
  let yaw = bot.entity.yaw
  try {
    for (let i = 0; Date.now() < end; i++) {
      bot.setControlState('sneak', i % 2 === 0)
      if (i % 4 === 0) { bot.setControlState('jump', true) } else bot.setControlState('jump', false)
      yaw += 0.9
      await s.guard(bot.look(yaw, Math.sin(i) * 0.6, true))
      bot.swingArm()
      await s.wait(220)
    }
  } finally {
    bot.clearControlStates()
  }
}

const ROASTS = [
  [/kill|out of the world/i, ['died to a slash command. Not even a mob wanted me', 'my own boss typed /kill. I am putting this in the review']],
  [/creeper|blown up/i, ['hugged a creeper. We both had feelings, only one had gunpowder', 'heard "sssss" and thought it was applause']],
  [/drown/i, ['drowned. In a game with a visible air bar. While looking at the air bar', 'tried to breathe water. Bold. Wrong, but bold']],
  [/fell|ground too hard/i, ['lost a fight with the ground. The ground did not even move', 'gravity: 1, artificial intelligence: 0']],
  [/lava|burn|flame/i, ['went for a swim in the orange water. It was not water', 'cooked myself. Finally, hot food']],
  [/skeleton|arrow|shot/i, ['got shot by a guy with no eyes. He still aimed better than me']],
  [/zombie|husk|drowned/i, ['lost to someone who walks with his arms out and has no brain. Relatable']],
  [/witch|magic/i, ['an old lady threw a drink at me and I died']],
  [/spider/i, ['killed by a bug. Not the kind I usually have']],
  [/./, ['died in a way science cannot explain, mostly because science was laughing', 'it was lag. It was not lag']]
]
function roast () {
  const { lastDeath, deaths } = stats.get()
  if (!lastDeath) return deaths ? `I died ${deaths} times and do not remember a single one. Must have been the head injuries` : 'I have never died. Give me a minute'
  const lines = ROASTS.find(([re]) => re.test(lastDeath.how))[1]
  return `death #${deaths}: ${lines[Math.floor(rand(0, lines.length))]}`
}

module.exports = { ore, list, store, take, chestReport, mine, give, guard, ripe, farm, light, house, dance, roast, findFood, foodInChest, GATHER }
