// Browser window with the gameplay. Starts on demand and is only reachable from this computer.
// prismarine-viewer is optional: without it everything else works, you just cannot watch.
const path = require('path')
const { createRequire } = require('module')

const PORT = +(process.env.VIEWER_PORT || 3007)
let server = null
let sockets = new Map() // socket -> function that detaches it from the bot
let current = null
let firstPerson = true

function load () {
  const root = path.dirname(require.resolve('prismarine-viewer/package.json'))
  const from = createRequire(path.join(root, 'package.json'))
  return {
    root,
    express: from('express'),
    socketio: from('socket.io'),
    supported: from('./viewer/lib/version').getVersion,
    WorldView: from('./viewer/lib/worldView').WorldView
  }
}

function attach (lib, socket) {
  const bot = current
  if (!bot?.entity) return socket.disconnect()
  socket.emit('version', bot.version)
  const view = new lib.WorldView(bot.world, 5, bot.entity.position, socket)
  view.init(bot.entity.position)
  const move = () => {
    if (!bot.entity) return
    const { position: pos, yaw, pitch } = bot.entity
    socket.emit('position', firstPerson ? { pos, yaw, pitch } : { pos, yaw, addMesh: true })
    view.updatePosition(pos)
  }
  const route = ({ path }) => socket.emit('primitive', path.length > 1 && !firstPerson
    ? { type: 'line', id: 'path', color: 0x5fd7d7, points: path.map(p => ({ x: p.x, y: p.y + 0.3, z: p.z })) }
    : { id: 'path' })
  bot.on('move', move)
  bot.on('path_update', route)
  view.listenToBot(bot)
  move()
  sockets.set(socket, () => {
    bot.removeListener('move', move)
    bot.removeListener('path_update', route)
    view.removeListenersFromBot(bot)
  })
  socket.on('disconnect', () => {
    sockets.get(socket)?.()
    sockets.delete(socket)
  })
}

// Returns { url } or { reply } with the reason why there is nothing to watch
async function watch (bot, first) {
  let lib
  try {
    lib = load()
  } catch {
    return { reply: 'the viewer is not installed, run: npm install' }
  }
  if (!bot?.entity) return { reply: 'the bot is not in the game yet' }
  if (!lib.supported(bot.version)) {
    return { reply: `the viewer cannot draw ${bot.version}: set VERSION=1.20.1 and VIAPROXY=1 in .env, then restart the bot` }
  }
  if (first !== firstPerson) drop() // open pages reconnect in the new mode
  firstPerson = first
  current = bot
  if (!server) {
    const app = lib.express()
    app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'watch.html')))
    app.use(lib.express.static(path.join(lib.root, 'public')))
    const http = require('http').createServer(app)
    lib.socketio(http).on('connection', socket => attach(lib, socket))
    await new Promise((resolve, reject) => http.once('error', reject).listen(PORT, '127.0.0.1', resolve))
    server = http
  }
  return { url: `http://localhost:${PORT}`, reply: `gameplay (${first ? "through the bot's eyes" : 'from outside'}): http://localhost:${PORT}` }
}

function drop () {
  const open = sockets
  sockets = new Map() // first, so that the disconnect handler does not detach twice
  for (const [socket, detach] of open) {
    detach()
    socket.conn.close() // the page reconnects by itself
  }
}

// After a reconnect the open page has to follow the new bot
function follow (bot) {
  current = bot
  drop()
}

module.exports = { watch, follow }
