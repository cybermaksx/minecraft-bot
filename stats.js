// Long-term memory: deaths, chest contents and the progress history for the panel charts.
const fs = require('fs')
const path = require('path')

const FILE = path.join(__dirname, 'stats.json')
const HISTORY = path.join(__dirname, 'progress.csv') // unix time, diamonds, iron, deaths

let data = { deaths: 0, diamond: 0, iron: 0, furnaces: [], chest: null, causes: {}, mined: {}, lastDeath: null, places: {}, goal: null }
try { data = { ...data, ...JSON.parse(fs.readFileSync(FILE)) } } catch {}
const save = () => fs.writeFileSync(FILE, JSON.stringify(data))

module.exports = {
  get: () => data,
  died () {
    data.deaths++
    save()
    return data.deaths
  },
  // The game tells the cause in chat, for example "was slain by Zombie"
  cause (how, pos) {
    data.causes[how] = (data.causes[how] || 0) + 1
    data.lastDeath = { how, pos, at: Date.now() }
    save()
  },
  mined (block) {
    data.mined[block] = (data.mined[block] || 0) + 1
    save()
  },
  sawChest (items, free) {
    data.chest = { items, free, at: Date.now() }
    this.stored(items.diamond || 0, (items.raw_iron || 0) + (items.iron_ingot || 0))
  },
  set (key, value) {
    data[key] = value
    save()
  },
  stored (diamond, iron) {
    data.diamond = diamond
    data.iron = iron
    save()
  },
  // Furnaces placed by the bot, so that after a restart it can collect what it left inside
  ownFurnace: pos => data.furnaces.includes(pos.toString()),
  addFurnace (pos) {
    data.furnaces = [...data.furnaces, pos.toString()].slice(-20)
    save()
  },
  // Once a minute write down everything we own: carried plus stored
  record (status) {
    setInterval(() => {
      const s = status()
      if (!s.online) return
      const row = [Math.round(Date.now() / 1000), s.diamond + data.diamond, s.iron + data.iron, data.deaths]
      fs.appendFile(HISTORY, row.join(',') + '\n', () => {})
    }, 60000)
  }
}
