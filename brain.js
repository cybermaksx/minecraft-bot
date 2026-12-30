// Decides what to do: survival first, then progress.
const { goals } = require('mineflayer-pathfinder')
const { Skills, GATHER, Aborted, PREY, RAW_MEAT, sleep, rand } = require('./skills')

const fs = require('fs')
const path = require('path')
const { Vec3 } = require('vec3')

const chores = require('./chores')
const stats = require('./stats')

const HOME_FILE = path.join(__dirname, 'home.json')
const TRIP = { diamond: 10, raw_iron: 32 } // carry loot home at this amount, 32 of anything else

const LEASE = 5 * 60000 // an AI agent silent for this long loses the controls

const EPITAPHS = ['skill issue', 'he died doing what he loved: grinding', 'press F', 'the vibes were off',
  'it was lag, obviously', 'speedrunning the respawn screen', 'natural selection']

const HOSTILE = new Set(['zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'bogged', 'parched',
  'spider', 'cave_spider', 'creeper', 'witch', 'slime', 'silverfish', 'pillager', 'vindicator', 'phantom', 'endermite'])
const SEE_FROM = { witch: 18, creeper: 11, skeleton: 13, stray: 13, bogged: 13, pillager: 16 }
const RUN_FROM = new Set(['creeper', 'witch', 'vindicator', 'warden'])

class Brain {
  constructor (bot, log) {
    this.bot = bot
    this.log = log
    this.s = new Skills(bot, log)
    this.alive = true
    this.paused = false
    this.loot = null
    this.reflex = false
    this.order = null // an order from the owner
    this.manual = false // an AI agent is playing: reflexes only, no plans of our own
    this.manualUntil = 0
    this.jobs = 0
    this.job = null // the last one-off order and how it went
    this.current = 'looking around'
    this.cooldown = {} // failed tasks are postponed
    this.loadHome()
    this.drops = [] // where we died and what is lying there: { pos, at, worth, tries }
    this.settling = false
    this.queue = [] // command lines to run one after another
    this.applyGoal()
    bot.on('respawn', () => { if (this.died) this.settle() })
    bot.on('death', () => {
      const pos = bot.entity.position.clone()
      this.died = true
      // Dying with empty pockets must not erase the memory of the full ones
      if (this.worth > 0) this.drops.push({ pos, at: Date.now(), worth: this.worth, tries: 0 })
      this.worth = this.counted = 0
      const deaths = stats.died()
      this.log(`died at ${pos.floored()}, death #${deaths}: ${EPITAPHS[deaths % EPITAPHS.length]}`)
      this.s.stations = []
      if (this.manual) this.setOrder(null, 'failed', 'the bot died')
      this.s.abort('death')
    })
  }

  loadHome () {
    try {
      const xyz = process.env.BED ? process.env.BED.split(',').map(Number) : JSON.parse(fs.readFileSync(HOME_FILE))
      if (xyz.length === 3 && xyz.every(Number.isFinite)) this.s.home = new Vec3(...xyz)
    } catch {}
    // LOOT=x,y,z is a past death spot: visit it once for the items when we have a pickaxe
    if (process.env.LOOT) {
      this.loot = new Vec3(...process.env.LOOT.split(',').map(Number))
      delete process.env.LOOT
    }
    this.log(this.s.home ? `home bed: ${this.s.home}` : 'home bed is unknown')
  }

  // We respawn at our bed. If it is not the one we know, the owner has moved
  async settle () {
    this.died = false
    this.settling = true // stand still until we know whose walls are around
    try {
      await sleep(2500)
      if (!this.alive || !this.bot.entity) return
      const { home } = this.s
      const here = this.bot.entity.position
      if (!home || home.distanceTo(here) > 50) this.setHome(4)
    } finally {
      this.settling = false
    }
  }

  // How much we would miss what we carry
  value () {
    return this.bot.inventory.slots.reduce((sum, i) => {
      if (!i) return sum
      if (/^(diamond|netherite)/.test(i.name)) return sum + 10 * (i.name === 'diamond' ? i.count : 3)
      if (/^(iron_|raw_iron|shield)/.test(i.name)) return sum + (/^(raw_iron|iron_ingot)$/.test(i.name) ? i.count : 6)
      return sum + (/^stone_(pickaxe|sword|axe)$/.test(i.name) ? 2 : 0)
    }, 0)
  }

  // The best heap within reach that has not despawned yet
  drop () {
    this.drops = this.drops.filter(d => Date.now() - d.at < 240000 && d.tries < 3)
    return this.drops.filter(d => d.pos.distanceTo(this.bot.entity.position) < 200).sort((a, b) => b.worth - a.worth)[0]
  }

  // Remember the nearest bed as home
  setHome (distance) {
    const bed = this.s.findBlock(/_bed$/, { distance })
    if (!bed) return null
    const old = this.s.home
    if (old && old.distanceTo(bed.position) > 50) {
      this.log(`moving house, the old one is at ${old}, its chest had: diamonds ${stats.get().diamond}, iron ${stats.get().iron}`)
      stats.stored(0, 0)
      stats.set('chest', null)
      this.s.chest = null
      this.done = false
    }
    this.s.home = bed.position
    fs.writeFileSync(HOME_FILE, JSON.stringify([bed.position.x, bed.position.y, bed.position.z]))
    this.log(`home bed saved: ${bed.position}`)
    return bed.position
  }

  isNight () { const t = this.bot.time.timeOfDay; return t > 12600 && t < 23400 }

  // The oxygen level stays low after respawn, so look at the water too
  drowning () { return (this.bot.oxygenLevel ?? 20) < 12 && this.s.headUnderWater() }

  threat () {
    const me = this.bot.entity.position
    return this.bot.nearestEntity(e => {
      if (!HOSTILE.has(e.name)) return false
      const d = e.position.distanceTo(me)
      if (d > (SEE_FROM[e.name] || 10) || Math.abs(e.position.y - me.y) > 5) return false
      if (/spider/.test(e.name) && !this.isNight() && d > 3) return false
      return d < 3 || this.canSee(e)
    })
  }

  canSee (e) {
    const eye = this.bot.entity.position.offset(0, 1.62, 0)
    const dir = e.position.offset(0, e.height * 0.8, 0).minus(eye)
    const dist = dir.norm()
    return !this.bot.world.raycast(eye, dir.normalize(), dist)
  }

  start () {
    this.watch = setInterval(() => {
      if (!this.bot.entity || this.bot.health <= 0) return
      // The pockets may be emptied a moment before we learn about the death: keep the last two values
      const now = this.value()
      this.worth = Math.max(now, this.counted || 0)
      this.counted = now
      if (this.reflex) return
      if (this.drowning() || this.s.buriedIn() || this.threat()) this.s.abort('threat')
    }, 400)
    if (!this.s.home) this.setHome(12) || this.log('no bed nearby')
    // The owner played and left us in a house far from the one we know: a bed with a chest is a home
    else if (this.s.homeDistance() > 200) {
      const bed = this.s.findBlock(/_bed$/, { distance: 12 })
      const ids = ['chest', 'barrel'].map(n => this.bot.registry.blocksByName[n].id)
      if (bed && this.bot.findBlocks({ point: bed.position, matching: ids, maxDistance: 10, count: 1 }).length) this.setHome(12)
    }
    this.loop()
  }

  stop () {
    this.alive = false
    clearInterval(this.watch)
    this.finish('cancelled', 'disconnected from the server')
    this.s.abort('disconnect')
  }

  // How the current one-off order ended: done, failed or cancelled
  finish (state, error) {
    if (this.job?.state !== 'running') return
    Object.assign(this.job, { state, error })
    this.manualUntil = Date.now() + LEASE
  }

  setManual (on) {
    if (on !== this.manual) this.log(on ? 'an AI agent took the controls' : 'the AI agent is off the controls')
    this.manual = on
    this.manualUntil = Date.now() + LEASE
  }

  setOrder (order, state = 'cancelled', why = 'replaced by another order') {
    this.finish(state, why)
    this.order = order
    this.paused = order?.name === 'standing by'
    if (!this.reflex) this.s.abort('order') // first survive, then obey
  }

  async loop () {
    while (this.alive) {
      this.s.resetAbort()
      if (this.bot.health <= 0 || this.settling) { await sleep(300); continue }
      const task = this.choose()
      if (task.name !== this.current) this.log(`→ ${task.name}`)
      this.current = task.name
      this.reflex = !!task.reflex
      try {
        if (this.s.untidy && !task.reflex) await this.s.tidyUp()
        await task.run()
      } catch (e) {
        if (!(e instanceof Aborted)) {
          this.log(`failed "${task.name}": ${e.message}`)
          if (process.env.DEBUG) console.error(e)
          this.cooldown[task.name] = Date.now() + 60000
          this.s.halt()
        }
      }
      this.reflex = false
      await sleep(rand(150, 500))
    }
  }

  // The dream: diamonds and iron, unless the owner wants something else
  applyGoal () {
    const goal = stats.get().goal
    this.s.wanted = goal ? [goal.item] : ['diamond', 'raw_iron']
    this.s.target = goal ? goal.n : 0
    this.done = false
  }

  // The next line of the queue. A line that starts no work is over at once
  runNext () {
    const line = this.queue.shift()
    this.log(`queue: ${line}, left ${this.queue.length}`)
    this.log(require('./commands').run(this.bot, this, line))
  }

  ready (name) { return (this.cooldown[name] || 0) < Date.now() }

  choose () {
    const { bot, s } = this
    if (this.s.buriedIn()) return { name: 'buried', reflex: true, run: () => this.s.digOut() }
    if (this.drowning()) return { name: 'drowning', reflex: true, run: () => this.s.surface() }

    const enemy = this.threat()
    if (enemy) return { name: `threat: ${enemy.name}`, reflex: true, run: () => this.defend(enemy) }

    if (this.paused) return { name: 'standing by', run: () => this.idle(2000) }

    // The agent went silent. A one-off order may still finish
    if (this.manual && this.job?.state !== 'running' && Date.now() > this.manualUntil) {
      this.setManual(false)
      this.order = null
    }
    const hungry = s.foodCount() && (bot.food < 16 || (bot.health < 18 && bot.food < 20))
    // Orders can take long, do not starve on the job
    if (this.order && !this.manual && bot.food < 7 && !s.foodCount() && (!this.isNight() || bot.food < 3 || chores.foodInChest()) && this.ready('looking for food')) {
      return { name: 'looking for food', run: () => chores.findFood(this) }
    }
    if ((this.manual || this.order) && this.ready('eating') && s.foodCount() && bot.food < (bot.health < 12 ? 18 : this.order ? 10 : 16)) {
      return { name: 'eating', run: () => s.eat() }
    }

    // Half dead and fed: catch a breath before going on
    if (this.order && !this.manual && bot.health < 10 && bot.food >= 18 && this.ready('healing')) {
      return { name: 'healing', run: () => this.idle(4000) }
    }

    if (!this.order && this.queue.length) this.runNext()
    if (this.order) return this.order
    if (this.manual) {
      if (hungry && this.ready('eating')) return { name: 'eating', run: () => s.eat() }
      if (this.armorWaiting() && this.ready('putting on armor')) return { name: 'putting on armor', run: () => s.equipArmor() }
      return { name: 'waiting for the AI agent', run: () => this.idle(1000) }
    }

    const tasks = []
    const add = (name, when, run) => { if (when && this.ready(name)) tasks.push({ name, run }) }

    add('eating', hungry, () => s.eat())
    const heap = this.drop()
    add('returning for my items', heap, () => this.recover(heap))

    add('healing', bot.health < 14 && bot.food >= 18, () => this.idle(4000))

    const overworld = bot.game.dimension.includes('overworld')
    const time = bot.time.timeOfDay
    if (!this.isNight()) this.sheltered = false
    const deep = !this.sheltered && s.underground() && !s.nearHome(bot.entity.position, 30) // a roof does not make it a mine
    if (overworld && this.isNight() && !deep) {
      const close = s.homeDistance() < 100
      add('waiting out the night at home', close, async () => { await s.goHome(); await this.idle(5000) })
      add('waiting out the night', s.tier('pickaxe') > 0 && !s.nearHome(bot.entity.position, 30), async () => {
        // An interruption must not lure us out of the shelter
        if (this.sheltered && s.underground()) return this.idle(3000)
        this.sheltered = true
        await s.shelter(() => this.isNight())
      })
    }
    if (s.home && overworld && !this.done) {
      const loot = s.loot()
      const some = Object.values(loot).some(n => n > 0)
      const geared = s.tier('pickaxe') >= 3 && s.hasArmor('chestplate')
      const enough = Object.entries(loot).some(([name, n]) =>
        (name !== 'raw_iron' || geared) && n >= Math.min(TRIP[name] || 32, s.target || Infinity))
      const packed = geared && some && bot.inventory.emptySlotCount() < 4
      // Cross the surface only by day
      add('taking loot to the chest', (enough || packed) && time < 11000, async () => { this.done = await s.deposit() })
    }

    add('putting on armor', this.armorWaiting(), () => s.equipArmor())
    // Lost far away: arm ourselves first, then walk
    add('going home, it is far', s.home && overworld && s.homeDistance() > 200 && time < 9000 &&
      s.tier('pickaxe') >= 2 && s.tier('sword') >= 2 && s.foodCount() >= 3, async () => {
      try { await s.goHome() } catch (e) {
        if (e instanceof Aborted) throw e
        this.log(`${e.message}, trying again in 10 minutes`)
        this.cooldown['going home, it is far'] = Date.now() + 600000
      }
    })
    add('hunting', s.foodCount() < 3 && bot.food < 17 && !(this.isNight() && bot.food > 6), () => chores.findFood(this))

    const goal = (name, done, run) => add(name, !done, async () => {
      await run()
      await s.packStations()
    })
    const have = (item, n = 1) => s.count(item) >= n
    const pick = s.tier('pickaxe')
    goal('wooden pickaxe', pick >= 1, () => s.obtain('wooden_pickaxe'))
    goal('stone pickaxe', pick >= 2, () => s.obtain('stone_pickaxe'))
    goal('stone sword', s.tier('sword') >= 2, () => s.obtain('stone_sword'))
    add('going to the old death spot for items', this.loot && this.loot.distanceTo(bot.entity.position) < 300, async () => {
      const pos = this.loot
      try {
        await s.near(pos, 2, 300000)
        await s.pickup(pos, 12)
        this.log('visited the death spot and picked up whatever was left')
        this.loot = null
      } catch (e) {
        if (!(e instanceof Aborted)) this.loot = null
        throw e
      }
    })
    goal('furnace', have('furnace') || s.stations.length, () => s.obtain('furnace'))
    const raw = bot.inventory.items().filter(i => RAW_MEAT.test(i.name)).reduce((n, i) => n + i.count, 0)
    goal('cooking food', raw < 3, () => s.cookFood())
    goal('stocking up on food', s.foodCount() >= (deep ? 3 : 5) || (deep && this.isNight()), () => s.hunt(PREY, () => s.foodCount() >= 7))
    goal('stocking up on wood', have('log', 6) || pick >= 3, () => s.obtain('log', 12))
    goal('portable crafting table', have('crafting_table') || pick >= 4, () => s.obtain('crafting_table'))
    goal('iron pickaxe', pick >= 3, () => s.obtain('iron_pickaxe'))
    goal('iron sword', s.tier('sword') >= 3, () => s.obtain('iron_sword'))
    for (const kind of ['chestplate', 'leggings', 'helmet', 'boots']) {
      goal(`iron ${kind}`, s.hasArmor(kind), () => s.obtain(`iron_${kind}`))
    }
    goal('shield', have('shield') || bot.inventory.slots[45], () => s.obtain('shield'))

    if (this.done) add('chest is full, waiting at home', s.home, async () => { await s.goHome(); await this.idle(5000) })
    add('mining ore', !this.done, () => GATHER[s.wanted[0]].y === undefined ? s.gather(s.wanted[0], s.count(s.wanted[0]) + 4) : s.mineOres(s.wanted))

    if (tasks.length) return tasks[0]
    return { name: 'looking around', run: () => this.idle(rand(3000, 9000)) }
  }

  armorWaiting () {
    const { bot, s } = this
    const empty = d => !bot.inventory.slots[bot.getEquipmentDestSlot(d)]
    const has = k => bot.inventory.items().some(i => i.name.endsWith('_' + k))
    return (empty('head') && has('helmet')) || (empty('torso') && has('chestplate')) ||
      (empty('legs') && has('leggings')) || (empty('feet') && has('boots')) ||
      (empty('off-hand') && s.items('shield').length > 0)
  }

  async defend (enemy) {
    const { bot, s } = this
    // Failed to shake off a regular mob twice: fight back, or we would run forever
    const cornered = this.fled >= 2 && !RUN_FROM.has(enemy.name)
    if (!cornered && (RUN_FROM.has(enemy.name) || bot.health <= 10)) {
      this.fled = Date.now() - (this.fledAt || 0) < 20000 ? this.fled + 1 : 1
      this.fledAt = Date.now()
      const away = await s.flee(enemy, enemy.name === 'witch' ? 32 : 20)
      if (!away && enemy.isValid) return enemy.name === 'creeper' ? s.fightCreeper(enemy) : s.fight(enemy, { minHealth: 0 })
      if (bot.health <= 14 && !this.threat()) await s.eat()
      return
    }
    if (await s.fight(enemy, { minHealth: cornered ? 0 : 9 })) {
      this.fled = 0
      await s.pickup(enemy.position.clone())
    }
  }

  async recover (heap) {
    try {
      await this.s.travel(heap.pos)
      await this.s.pickup(heap.pos, 12)
      this.log('visited the death spot and picked up whatever was left')
      this.drops = this.drops.filter(d => d !== heap)
    } catch (e) {
      if (!(e instanceof Aborted)) heap.tries++ // a fight interrupts the trip but does not count
      throw e
    }
  }

  // Stand and look at the nearest player or around
  async idle (ms) {
    const { bot, s } = this
    const p = bot.nearestEntity(e => e.type === 'player' && e.position.distanceTo(bot.entity.position) < 12)
    if (p) await s.guard(bot.lookAt(p.position.offset(0, 1.6, 0)))
    else await s.guard(bot.look(rand(-Math.PI, Math.PI), rand(-0.3, 0.3)))
    if (bot.entity.isInWater) bot.setControlState('jump', true) // stay afloat
    try { await s.wait(ms) } finally { bot.setControlState('jump', false) }
  }

  // ---------- orders ----------
  follow (username) {
    this.setOrder({
      name: `following ${username}`,
      run: async () => {
        const e = this.bot.players[username]?.entity
        if (!e) return this.idle(2000)
        this.bot.pathfinder.setGoal(new goals.GoalFollow(e, 2), true)
        await this.s.wait(3000)
      }
    })
  }

  guard (username) {
    this.setOrder({ name: username ? `guarding ${username}` : 'guarding home', run: () => chores.guard(this, username, HOSTILE) })
  }

  // One-off order: the bot returns to its own business afterwards
  once (name, fn) {
    const order = {
      name,
      run: async () => {
        let error
        try {
          await fn()
        } catch (e) {
          if (e instanceof Aborted) throw e // a fight interrupts the order, it starts over afterwards
          error = e.message
          this.log(error)
          this.s.halt()
        }
        if (this.order !== order) return
        this.finish(error ? 'failed' : 'done', error)
        this.order = null
      }
    }
    this.setOrder(order)
    this.job = { id: ++this.jobs, name, state: 'running' }
    return this.job
  }
}

module.exports = { Brain }
