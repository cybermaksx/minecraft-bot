const mineflayer = require('mineflayer')
const { pathfinder } = require('mineflayer-pathfinder')
const { Brain } = require('./brain')
const commands = require('./commands')
const control = require('./control')
const mirror = require('./mirror')
const stats = require('./stats')
const viewer = require('./viewer')

const env = process.env
const owners = (env.OWNERS || '').split(',').map(s => s.trim()).filter(Boolean)
const recent = [] // the last log lines, for AI agents
const log = m => {
  const line = `[${new Date().toLocaleTimeString('en-GB')}] ${m}`
  console.log(line)
  recent.push(line)
  if (recent.length > 100) recent.shift()
}
let retry = 0
let quitting = false
let bot
let brain

function connect () {
  log(`connecting to ${env.HOST || 'localhost'}:${env.PORT || 25565}`)
  bot = mineflayer.createBot({
    host: env.HOST || 'localhost',
    port: +(env.PORT || 25565),
    username: env.BOT_USERNAME || 'Steve_Helper',
    auth: env.AUTH || 'offline',
    version: env.VERSION || false
  })
  bot.loadPlugin(pathfinder)
  mirror.follow(bot)
  brain = null
  let ended = false

  bot.once('spawn', () => {
    log(`joined as ${bot.username}, version ${bot.version}`)
    retry = 0
    viewer.follow(bot)
    setTimeout(() => {
      if (ended) return
      brain = new Brain(bot, log)
      brain.start()
    }, 3000)
  })

  bot.on('messagestr', (msg, position) => {
    if (position === 'chat') return
    log(`server: ${msg}`)
    // Our own obituary
    if (msg.startsWith(`${bot.username} `) && !/^\S+ (joined|left|has) /.test(msg)) {
      const p = bot.entity?.position.floored()
      stats.cause(msg.slice(bot.username.length + 1), p && [p.x, p.y, p.z])
    }
    if (!env.LOGIN_PASSWORD) return
    if (/\/reg(ister)?\b/i.test(msg)) bot.chat(`/register ${env.LOGIN_PASSWORD} ${env.LOGIN_PASSWORD}`)
    else if (/\/l(ogin)?\b/i.test(msg)) bot.chat(`/login ${env.LOGIN_PASSWORD}`)
  })

  let lastReply = 0
  bot.on('chat', (user, text) => {
    if (user === bot.username) return
    log(`<${user}> ${text}`)
    if (text.startsWith('!')) {
      if (brain && owners.includes(user)) bot.chat(commands.run(bot, brain, text.slice(1), user).slice(0, 250))
      return
    }
    if (Date.now() - lastReply < 8000) return
    let answer
    if (/\b(are you|you) a? ?bot\b|^bot\s*\?/i.test(text)) answer = 'yes, I am a bot'
    else if (/^(hi|hello|hey)\b/i.test(text)) answer = `hi, ${user}`
    if (!answer) return
    lastReply = Date.now()
    setTimeout(() => { if (!ended) bot.chat(answer) }, 1500 + Math.random() * 2000)
  })

  bot.on('kicked', r => log(`kicked: ${typeof r === 'string' ? r : JSON.stringify(r)}`))
  bot.on('error', e => log(`error: ${e.message || e.code}`))
  bot.once('end', reason => {
    ended = true
    brain?.stop()
    brain = null
    if (quitting) return process.exit(0)
    const delay = Math.min(300, 10 * 2 ** retry++)
    log(`disconnected (${reason}), reconnecting in ${delay} s`)
    setTimeout(connect, delay * 1000)
  })
}

function shutdown () {
  if (quitting) process.exit(0)
  quitting = true
  log('leaving')
  bot.quit()
  setTimeout(() => process.exit(0), 2000)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

stats.record(() => commands.status(bot, brain))
control.listen({ state: () => ({ bot, brain }), shutdown, log, recent })
connect()
