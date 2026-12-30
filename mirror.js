// The real Minecraft as a screen. The bot's packets are copied to a game window on this
// computer, so it shows what the bot sees: world, hand, health, inventory. The server knows
// nothing about it: no second player joins, and nothing the window sends goes anywhere.
const { createServer, createSerializer } = require('minecraft-protocol')

const PORT = +(process.env.MIRROR_PORT || 25571)
const FRAME = 16 // ms between camera moves
const TICK = 50

// Made here instead of copied, or meant for the bot alone
const SKIP = new Set(['login', 'position', 'player_rotation', 'abilities', 'keep_alive', 'ping', 'kick_disconnect', 'camera',
  'bundle_delimiter', 'player_chat', 'profileless_chat', 'system_chat', 'action_bar', 'hide_message', 'chat_suggestions',
  'declare_commands', 'tab_complete', 'server_data', 'resource_pack_send', 'acknowledge_player_digging', 'vehicle_move',
  'open_window', 'open_horse_window', 'open_book', 'open_sign_entity', 'trade_list', 'craft_progress_bar', 'close_window',
  'craft_recipe_response', 'window_items', 'set_slot', 'held_item_slot', 'select_advancement_tab', 'transfer', 'start_configuration'])
// Only the last one matters
const LAST = new Set(['difficulty', 'tags', 'declare_recipes', 'feature_flags', 'update_health', 'experience', 'spawn_position',
  'update_time', 'update_view_position', 'update_view_distance', 'simulation_distance', 'initialize_world_border', 'playerlist_header'])
// All of them matter, in order
const ALL = new Set(['player_info', 'player_remove', 'teams', 'boss_bar', 'scoreboard_objective', 'scoreboard_score', 'scoreboard_display_objective'])
const SPAWN = new Set(['spawn_entity', 'named_entity_spawn', 'spawn_entity_experience_orb'])
// What a late viewer has to know about an entity, besides where it is
const ENTITY = new Set(['entity_metadata', 'entity_equipment', 'entity_update_attributes', 'entity_effect', 'remove_entity_effect',
  'set_passengers', 'attach_entity'])
const BLOCKS = new Set(['block_change', 'multi_block_change', 'tile_entity_data', 'update_light', 'chunk_biomes'])

const state = { bot: null, login: null, respawn: null, last: new Map(), all: [], weather: new Map(), chunks: new Map(), entities: new Map() }
const viewers = new Set()
const waiting = new Set() // windows left without a bot for a moment
let server = null

const degrees = r => r * 180 / Math.PI
const chunkOf = (name, d) => {
  if (name === 'multi_block_change') return `${d.chunkCoordinates.x},${d.chunkCoordinates.z}`
  if (d.location) return `${d.location.x >> 4},${d.location.z >> 4}`
  return `${d.chunkX},${d.chunkZ}`
}

function newWorld () {
  state.chunks.clear()
  state.entities.clear()
  state.weather.clear()
}

// Remember enough to show the world to a window opened later
function remember (name, data, raw) {
  const keep = () => Buffer.from(raw)
  if (name === 'login') {
    newWorld()
    state.last.clear()
    state.all = []
    state.respawn = null
    state.login = keep()
  } else if (name === 'respawn') {
    newWorld()
    state.respawn = keep()
  } else if (LAST.has(name)) state.last.set(name, keep())
  else if (ALL.has(name)) {
    state.all.push(keep())
    if (state.all.length > 20000) state.all.splice(0, 5000)
  } else if (name === 'game_state_change') state.weather.set(data.reason, keep())
  else if (name === 'map_chunk') state.chunks.set(`${data.x},${data.z}`, [keep()])
  else if (name === 'unload_chunk') state.chunks.delete(`${data.chunkX},${data.chunkZ}`)
  else if (BLOCKS.has(name)) state.chunks.get(chunkOf(name, data))?.push(keep())
  else if (SPAWN.has(name)) state.entities.set(data.entityId, { spawn: keep(), more: [] })
  else if (name === 'entity_destroy') for (const id of data.entityIds) state.entities.delete(id)
  else if (ENTITY.has(name)) {
    const id = data.entityId ?? data.vehicleId
    if (id === state.bot.entity?.id && !state.entities.has(id)) state.entities.set(id, { more: [] })
    const e = state.entities.get(id)
    if (!e) return
    e.more.push(keep())
    if (e.more.length > 300) e.more.splice(0, 100)
  }
}

function send (name, data) {
  for (const v of viewers) v.write(name, data)
}

function inventory (bot) {
  const Item = require('prismarine-item')(bot.registry)
  return {
    windowId: 0,
    stateId: 0,
    items: Array.from({ length: 46 }, (_, i) => Item.toNotch(bot.inventory.slots[i])),
    carriedItem: Item.toNotch(null)
  }
}

// Floating, or the window would add gravity of its own between our updates
const FLOAT = { flags: 6, flyingSpeed: 0, walkingSpeed: 0.1 }

function welcome (v) {
  const { bot } = state
  v.writeRaw(state.login)
  if (state.respawn) v.writeRaw(state.respawn)
  v.write('abilities', FLOAT)
  for (const raw of state.last.values()) v.writeRaw(raw)
  for (const raw of state.all) v.writeRaw(raw)
  const { x, y, z } = bot.entity.position
  // The nearest chunks first
  const far = key => { const [cx, cz] = key.split(',').map(Number); return Math.hypot(cx * 16 - x, cz * 16 - z) }
  for (const key of [...state.chunks.keys()].sort((a, b) => far(a) - far(b))) for (const raw of state.chunks.get(key)) v.writeRaw(raw)
  v.write('position', { x, y, z, yaw: 180 - degrees(bot.entity.yaw), pitch: -degrees(bot.entity.pitch), flags: 0, teleportId: 1 })
  for (const raw of state.weather.values()) v.writeRaw(raw)
  for (const [id, e] of state.entities) {
    if (e.spawn) v.writeRaw(e.spawn)
    for (const raw of e.more) v.writeRaw(raw)
    const now = bot.entities[id]
    if (!now || !e.spawn) continue
    const angle = a => Math.round(a * 256 / 360) << 24 >> 24
    const yaw = angle(180 - degrees(now.yaw))
    v.write('entity_teleport', { entityId: id, ...now.position, yaw, pitch: angle(-degrees(now.pitch)), onGround: true })
    v.write('entity_head_rotation', { entityId: id, headYaw: yaw })
  }
  v.write('window_items', inventory(bot))
  v.write('held_item_slot', { slot: bot.quickBarSlot })
  viewers.add(v)
}

function follow (bot) {
  state.bot = bot
  state.login = null
  const client = bot._client
  let serializer
  bot.once('login', () => {
    serializer = createSerializer({ state: 'play', isServer: true, version: bot.version })
  })
  client.on('packet', (data, { name, state: phase }, raw) => {
    if (phase !== 'play' || state.bot !== bot) return
    // Reading this packet spoils its buffer: the parser clears the "more items follow" bits in place
    if (name === 'entity_equipment' && serializer) raw = serializer.createPacketBuffer({ name, params: data })
    remember(name, data, raw)
    if (viewers.size && !SKIP.has(name)) for (const v of viewers) v.writeRaw(raw)
  })

  // The bot's own arm: the server does not tell us about it
  const write = client.write
  client.write = (name, data) => {
    if (name === 'arm_animation' && viewers.size && bot.entity) send('animation', { entityId: bot.entity.id, animation: 0 })
    return write.call(client, name, data)
  }
  bot.on('message', (msg, position) => {
    if (viewers.size) send('system_chat', { content: JSON.stringify(msg.json), isActionBar: position === 'game_info' })
  })

  // The bot moves 20 times a second. Glide between the last two positions to get a smooth picture
  let from = null
  let to = null
  let since = 0
  let slot = -1
  let dirty = false
  let dig = null
  const pose = () => ({ p: bot.entity.position.clone(), yaw: bot.entity.yaw, pitch: bot.entity.pitch })
  bot.on('physicsTick', () => {
    from = to
    to = pose()
    since = Date.now()
  })
  bot.once('spawn', () => {
    bot.inventory.on('updateSlot', () => { dirty = true })
    setTimeout(() => {
      if (state.bot !== bot || !bot.entity) return
      for (const v of waiting) welcome(v)
      waiting.clear()
    }, 2000)
  })

  const glide = setInterval(() => {
    if (!viewers.size || !bot.entity || !to) return
    const a = from && from.p.distanceTo(to.p) < 4 ? from : to // a teleport is not a glide
    const k = Math.min(1, (Date.now() - since) / TICK)
    const turn = Math.atan2(Math.sin(to.yaw - a.yaw), Math.cos(to.yaw - a.yaw))
    send('position', {
      x: a.p.x + (to.p.x - a.p.x) * k,
      y: a.p.y + (to.p.y - a.p.y) * k,
      z: a.p.z + (to.p.z - a.p.z) * k,
      yaw: 180 - degrees(a.yaw + turn * k),
      pitch: -degrees(a.pitch + (to.pitch - a.pitch) * k),
      flags: 0,
      teleportId: 1
    })
  }, FRAME)

  const slow = setInterval(() => {
    if (!viewers.size || !bot.entity) return
    send('abilities', FLOAT)
    if (dirty) send('window_items', inventory(bot))
    dirty = false
    if (slot !== bot.quickBarSlot) send('held_item_slot', { slot: slot = bot.quickBarSlot })
    // Cracks on the block we are digging
    const block = bot.targetDigBlock
    if (dig && (!block || !dig.at.equals(block.position))) {
      send('block_break_animation', { entityId: -7, location: dig.at, destroyStage: -1 })
      dig = null
    }
    if (block) {
      dig ??= { at: block.position, start: Date.now(), time: Math.max(1, bot.digTime(block)) }
      send('block_break_animation', { entityId: -7, location: dig.at, destroyStage: Math.min(9, Math.floor((Date.now() - dig.start) / dig.time * 10)) })
    }
  }, TICK)

  bot.once('end', () => {
    clearInterval(glide)
    clearInterval(slow)
    // Keep the windows open: they get the new world when the bot returns
    for (const v of viewers) {
      v.write('system_chat', { content: JSON.stringify({ text: 'The bot lost the connection, waiting for it to return', color: 'yellow' }), isActionBar: false })
      waiting.add(v)
    }
    viewers.clear()
  })
}

// Opens the door for the game window. Only this computer can come in
async function open (bot) {
  if (!bot?.entity || !state.login) return { reply: 'the bot is not in the game yet' }
  if (server && server.version !== bot.version) {
    server.close()
    server = null
  }
  if (!server) {
    server = createServer({
      host: '127.0.0.1', port: PORT, version: bot.version, 'online-mode': false, enforceSecureProfile: false, motd: "The bot's eyes", maxPlayers: 5
    })
    server.version = bot.version
    server.on('playerJoin', v => {
      v.on('error', () => {})
      v.on('end', () => { viewers.delete(v); waiting.delete(v) })
      if (!state.bot?.entity || !state.login) return waiting.add(v)
      welcome(v)
    })
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject) })
      .catch(e => { server = null; throw e })
    server.on('error', () => {})
  }
  return { mirror: { port: PORT, version: bot.version, name: bot.username } }
}

module.exports = { follow, open }
