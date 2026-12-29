// Local control channel: one JSON object per line over a Unix socket.
// {"agent":"get","args":{...}} is the AI agent's door, see agent.js
// {"cmd":"stop"} -> {"reply":"standing by"};  {"cmd":":status"} -> {"status":{...}}
const net = require('net')
const fs = require('fs')
const path = require('path')
const agent = require('./agent')
const commands = require('./commands')
const viewer = require('./viewer')

const SOCKET = path.join(__dirname, 'control.sock')

function listen ({ state, shutdown, log, recent }) {
  fs.rmSync(SOCKET, { force: true })
  const server = net.createServer(conn => {
    let buf = ''
    conn.setEncoding('utf8')
    conn.on('error', () => {})
    conn.on('data', async chunk => {
      buf += chunk
      if (buf.length > 10000) return conn.destroy()
      const lines = buf.split('\n')
      buf = lines.pop()
      for (const line of lines) {
        let out
        try {
          const { cmd, agent: action, args } = JSON.parse(line)
          const { bot, brain } = state()
          if (action) out = await agent.handle({ bot, brain, recent, log }, action, args || {})
          else if (cmd === ':status') out = { status: commands.status(bot, brain) }
          else if (/^watch( outside)?$/.test(cmd)) out = await viewer.watch(bot, cmd !== 'watch outside')
          else if (cmd === 'shutdown') {
            out = { reply: 'shutting down' }
            setTimeout(shutdown, 100)
          } else {
            log(`panel> ${cmd}`)
            out = { reply: commands.run(bot, brain, String(cmd)) }
          }
        } catch (e) {
          out = { reply: `error: ${e.message}` }
        }
        conn.write(JSON.stringify(out) + '\n')
      }
    })
  })
  server.on('error', e => log(`control channel error: ${e.message}`))
  const mask = process.umask(0o177) // only the current user may connect
  server.listen(SOCKET, () => process.umask(mask))
  process.on('exit', () => fs.rmSync(SOCKET, { force: true }))
}

module.exports = { listen }
