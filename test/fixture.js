const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gitcrab-fixture-')))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding:'utf8' }).trim()
  const write = (file, text) => fs.writeFileSync(path.join(root, file), text)
  git('init','-q','-b','main')
  git('config','user.name','Alex Chen')
  git('config','user.email','alex@example.org')
  git('config','commit.gpgsign','false')
  const commit = msg => { git('add','-A'); git('commit','-qm', msg) }
  write('old [1].js','export const theme = "dark"\n')
  commit('Initialize settings')
  git('switch','-qc','feat/timeline')
  git('mv','old [1].js','theme.js')
  commit('Rename theme settings')
  write('timeline.js','const count = 1\n')
  commit('Render timeline in the activity panel')
  git('switch','-q','main')
  write('notes.md','draft\n')
  commit('Document the release workflow')
  git('merge','-q','--no-ff','feat/timeline','-m','Merge timeline view')
  write('timeline.js','const count = 2\n')
  git('add','timeline.js')
  write('timeline.js','const count = 3\n')
  write('palette.js','const color = "mint"\n')
  fs.unlinkSync(path.join(root,'notes.md'))
  return { root, git, write }
}
module.exports = fixture
if (require.main === module) console.log(fixture().root)
