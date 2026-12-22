const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')
const fs = require('node:fs')
const fixture = require('./fixture')

async function setup(t, roots, methods = {}) {
  const watchers = new Map(), refreshed = []
  const uri = fsPath => ({ fsPath, toString: () => 'file://' + fsPath })
  const wrap = root => ({
    ...methods,
    rootUri: uri(root),
    status: () => refreshed.push(root),
    state: {
      HEAD: { name: 'main' }, remotes: [], indexChanges: [], mergeChanges: [],
      workingTreeChanges: [], untrackedChanges: [],
      ...methods.state,
      onDidChange(fn) {
        watchers.set(root, fn)
        return { dispose: () => watchers.delete(root) }
      }
    }
  })
  let close, open
  const api = {
    git: { path: 'git' },
    get repositories() { return roots.map(wrap) },
    getRepository: () => wrap(roots[0]),
    onDidCloseRepository(fn) { close = fn },
    onDidOpenRepository(fn) { open = fn }
  }
  const providers = {}, commands = {}
  const noop = () => {}
  const vscode = {
    Uri: class {
      static file = uri
      static joinPath(base, file) { return uri(path.join(base.fsPath, file)) }
    },
    extensions: { getExtension: () => ({ activate: () => ({ getAPI: () => api }) }) },
    window: {
      showErrorMessage: assert.fail,
      activeTextEditor: { document: { uri: uri(roots[0] + '/active.js') } },
      createTextEditorDecorationType: noop, onDidChangeActiveTextEditor: noop, onDidChangeTextEditorSelection: noop,
      registerWebviewViewProvider(name, provider) { providers[name] = provider }
    },
    ThemeColor: class {},
    workspace: { registerTextDocumentContentProvider: noop, onDidSaveTextDocument: noop, onDidChangeTextDocument: noop,
      getConfiguration: () => ({ get: () => '' }) },
    commands: { registerCommand(name, fn) { commands[name] = fn } }
  }
  const original = Module.prototype.require
  const mock = t.mock.method(Module.prototype, 'require', function (name) {
    return name === 'vscode' ? vscode : original.call(this, name)
  })
  const { activate } = require('../src/extension')
  delete require.cache[require.resolve('../src/extension')]
  mock.mock.restore()
  const subscriptions = []
  t.after(() => subscriptions.forEach(s => s?.dispose()))
  const settings = new Map()
  const globalState = { get: (key, fallback) => settings.get(key) ?? fallback, update: (key, value) => settings.set(key, value) }
  await activate({ subscriptions, extensionUri: uri(path.resolve(__dirname, '..')), globalState })
  function connect(name) {
    const messages = []
    let send
    providers[name].resolveWebviewView({
      visible: true, onDidDispose: noop, onDidChangeVisibility: noop,
      webview: { asWebviewUri: u => u, postMessage: m => messages.push(m), onDidReceiveMessage(fn) { send = fn } }
    })
    send({ type: 'ready' })
    return { send, messages }
  }
  const sidebar = connect('gitcrab.changes')
  const graph = connect('gitcrab.commitGraph')
  const state = () => sidebar.messages.findLast(m => m.type === 'state')
  return { sidebar, graph, state, commands, vscode, watchers, refreshed, close, open, wrap, settings }
}

test('GitCrab registers the commands declared in its manifest', async t => {
  const { name, displayName, publisher, contributes } = require('../package.json')
  assert.equal(displayName, 'GitCrab')
  assert.equal(publisher + '.' + name, 'lkzcover.gitcrab')
  const { commands } = await setup(t, ['/repos/demo'])
  const ids = contributes.commands.map(item => item.command)
  assert.ok(ids.every(id => id.startsWith(name + '.')))
  assert.deepEqual(Object.keys(commands).sort(), ids.sort())
})

test('sidebar, graph and Git actions follow the chosen root across fresh API wrappers', async t => {
  const roots = ['/repos/card-provider-paynetics', '/repos/processing-api']
  const { sidebar, graph, state, commands, watchers, refreshed, close, open, wrap } = await setup(t, roots)
  const first = state().root
  const second = state().repos[1].root
  sidebar.send({ type: 'select', root: second })
  assert.equal(state().root, second)
  assert.equal(graph.messages.at(-1).repo, 'processing-api')
  await commands['gitcrab.refresh']()
  assert.deepEqual(refreshed, [roots[1]])
  const version = state().version
  watchers.get(roots[1])()
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.ok(state().version > version)
  assert.equal(state().root, second)
  assert.equal(graph.messages.length, 2)
  const removed = roots.pop()
  close(wrap(removed))
  assert.equal(state().root, first)
  assert.ok(!watchers.has(removed))
  roots.push(removed)
  open(wrap(removed))
  sidebar.send({ type: 'select', root: second })
  assert.equal(state().root, second)
  assert.ok(watchers.has(removed))
  for (const root of ['/z/api-10', '/b/API-2', '/a/API-2']) {
    roots.push(root)
    open(wrap(root))
  }
  assert.deepEqual(state().repos.map(r => r.path), [
    '/a/API-2', '/b/API-2', '/z/api-10', '/repos/card-provider-paynetics', '/repos/processing-api'
  ])
  assert.equal(state().root, second)
})

test('branch switching checks live and missing worktrees of the selected nested repository', async t => {
  const { root, git } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const nested = path.join(root, 'processing-api')
  const tree = path.join(root, 'wt processing-api')
  const branch = 'pr/processing-api'
  git('branch', branch)
  git('clone', '-q', '.', nested)
  git('-C', nested, 'worktree', 'add', '-q', '-b', branch, tree)
  const checkouts = [], opened = [], warnings = []
  const { sidebar, state, commands, vscode } = await setup(t, [root, nested], {
    getRefs({ pattern }) {
      return pattern === 'refs/heads/' ? ['main', branch].map(name => ({ name, type: 0, commit: 'abc' })) : []
    },
    checkout(name) { checkouts.push([this.rootUri.fsPath, name]) }
  })
  sidebar.send({ type: 'select', root: state().repos.find(r => r.path === nested).root })
  vscode.commands.executeCommand = (command, uri, newWindow) => opened.push([command, uri.fsPath, newWindow])
  vscode.window.showInformationMessage = (message, options, open) => {
    assert.equal(options.detail, tree)
    return open
  }
  vscode.window.showWarningMessage = (message, options) => warnings.push(options.detail)
  let item
  vscode.window.showQuickPick = items => {
    assert.equal(items[0].description, 'Current')
    item = items.find(i => i.label === branch)
    return item
  }
  await commands['gitcrab.branch']()
  assert.equal(item.description, 'In another worktree')
  assert.equal(item.detail, tree)
  assert.deepEqual(opened, [['vscode.openFolder', tree, true]])
  fs.rmSync(tree, { recursive: true })
  await commands['gitcrab.branch']()
  assert.equal(item.description, 'Missing worktree')
  assert.ok(warnings[0].includes(nested) && warnings[0].includes(tree))
  assert.match(warnings[0], /git worktree prune --dry-run --verbose/)
  assert.deepEqual(checkouts, [])
  assert.match(git('-C', nested, 'worktree', 'list', '--porcelain'), /prunable/)
  git('-C', nested, 'worktree', 'prune')
  await commands['gitcrab.branch']()
  assert.equal(item.description, 'Local')
  assert.deepEqual(checkouts, [[nested, branch]])
})

test('Copilot targets the selected root and preserves both commit drafts on cancellation', async t => {
  const roots = ['/repos/app', '/repos/app/api']
  const uri = { fsPath: roots[1] + '/index.js' }
  const inputBox = { value: 'Source Control draft' }
  const { sidebar, state, vscode } = await setup(t, roots, {
    inputBox, state: { indexChanges: [{ uri, originalUri: uri, status: 0 }] }
  })
  const root = 'file://' + roots[1]
  sidebar.send({ type: 'select', root })
  const generate = text => sidebar.send({ type: 'generate', root, text, version: state().version })
  const generated = () => sidebar.messages.filter(m => m.type === 'generated')
  const response = 'Update API\n\nHandle empty requests.'
  vscode.commands.executeCommand = (command, target) => {
    assert.equal(command, 'github.copilot.git.generateCommitMessage')
    assert.equal(target.fsPath, roots[1])
    assert.equal(sidebar.messages.at(-1).generating, true)
    inputBox.value = response
  }
  vscode.window.showWarningMessage = () => undefined
  await generate('Keep this draft')
  assert.deepEqual(generated(), [])
  await generate('')
  assert.deepEqual(generated(), [{ type: 'generated', root, previous: '', text: response }])
  assert.equal(inputBox.value, 'Source Control draft')
  assert.equal(state().busy, false)
  vscode.commands.executeCommand = () => {}
  vscode.window.setStatusBarMessage = () => {}
  await generate('')
  assert.equal(generated().length, 1)
  assert.equal(inputBox.value, 'Source Control draft')
  vscode.commands.executeCommand = () => { throw Error('Command not found') }
  vscode.commands.getCommands = () => []
  const errors = []
  vscode.window.showErrorMessage = message => errors.push(message)
  await generate('')
  assert.match(errors[0], /Enable GitHub Copilot/)
  assert.equal(state().busy, false)
})

test('prompt settings open without changing the agent or starting generation', async t => {
  const { sidebar, state, vscode, settings } = await setup(t, ['/repos/app'])
  const calls = []
  vscode.commands.executeCommand = (...args) => calls.push(args)
  vscode.window.showQuickPick = items => items.find(i => i.label.includes('Configure Commit Message Prompt'))
  await sidebar.send({ type: 'agent', root: state().root })
  assert.deepEqual(calls, [['workbench.action.openSettings', '@id:gitcrab.commitMessagePrompt']])
  assert.equal(settings.has('commitAgent'), false)
  assert.equal(state().busy, false)
})

test('Copilot uses the latest repository prompt and returns to Source Control when cleared', async t => {
  const { root } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const uri = { fsPath: path.join(root, 'timeline.js') }
  const inputBox = { value: 'Native draft' }
  const { sidebar, state, vscode } = await setup(t, ['/other', root], {
    inputBox, state: { indexChanges: [{ uri, originalUri: uri, status: 0 }] }
  })
  const selected = 'file://' + root
  sidebar.send({ type: 'select', root: selected })
  const generate = () => sidebar.send({ type: 'generate', root: selected, text: '', version: state().version })
  let instructions = 'Пиши по-русски.\nИспользуй Conventional Commits.'
  vscode.workspace.getConfiguration = (section, resource) => {
    assert.equal(section, 'gitcrab')
    assert.equal(resource.fsPath, root)
    return { get: key => key === 'commitMessagePrompt' ? instructions : undefined }
  }
  const prompts = []
  vscode.LanguageModelChatMessage = { User: text => ({ text }) }
  vscode.lm = { selectChatModels: selector => {
    assert.deepEqual(selector, { vendor: 'copilot' })
    return [{ sendRequest([message]) {
      prompts.push(message.text)
      return { text: ['fix: ', 'исправить счётчик\n'] }
    } }]
  } }
  await generate()
  await generate()
  assert.equal(prompts[0], prompts[1])
  assert.ok(prompts[0].startsWith(instructions))
  assert.match(prompts[0], /\+const count = 2/)
  assert.doesNotMatch(prompts[0], /count = 3|72 characters/)
  assert.equal(sidebar.messages.findLast(m => m.type === 'generated').text, 'fix: исправить счётчик')
  assert.equal(inputBox.value, 'Native draft')
  instructions = 'Subject only'
  await generate()
  assert.ok(prompts[2].startsWith(instructions))
  instructions = '  \n '
  vscode.commands.executeCommand = () => { inputBox.value = 'Default message' }
  await generate()
  assert.equal(prompts.length, 3)
  assert.equal(sidebar.messages.findLast(m => m.type === 'generated').text, 'Default message')
})

test('large staged diffs produce one draft and cancellation, failure or index changes keep the existing text', async t => {
  const { root, git, write } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const uri = { fsPath: path.join(root, 'timeline.js') }
  const { sidebar, state, vscode } = await setup(t, [root], {
    state: { indexChanges: [{ uri, originalUri: uri, status: 0 }] }
  })
  write('timeline.js', 'START' + 'x'.repeat(75000) + 'END\n')
  git('add', '--', 'timeline.js')
  write('timeline.js', 'private unstaged text')
  const prompts = [], progress = [], errors = []
  const previous = 'Keep this draft'
  const generate = () => sidebar.send({ type:'generate', root:state().root, text:previous, version:state().version })
  const drafts = () => sidebar.messages.filter(m => m.type === 'generated')
  let mode = 'success'
  vscode.workspace.getConfiguration = () => ({ get: () => 'Use Russian.' })
  vscode.window.showWarningMessage = (message, options, replace) => replace
  vscode.window.showErrorMessage = message => errors.push(message)
  vscode.ProgressLocation = { Notification: 15 }
  vscode.CancellationError = Error
  vscode.window.withProgress = (options, run) => {
    assert.equal(options.cancellable, true)
    prompts.length = 0
    return run({ report: value => progress.push(value.message) }, { isCancellationRequested: false })
  }
  vscode.LanguageModelChatMessage = { User: text => ({ text }) }
  vscode.lm = { selectChatModels: () => [{ sendRequest([message], options, token) {
    prompts.push(message.text)
    if (mode === 'cancel') token.isCancellationRequested = true
    if (mode === 'fail' && prompts.length === 2) throw Error('Agent unavailable')
    if (mode === 'change' && prompts.length === 3) git('add', '--', 'timeline.js')
    return { text: ['First note', 'Second note', 'Обновить график'].slice(prompts.length - 1, prompts.length) }
  } }] }
  await generate()
  assert.equal(prompts.length, 3)
  assert.match(prompts[0], /\+START/)
  assert.match(prompts[1], /END/)
  assert.doesNotMatch(prompts.join(''), /private unstaged|palette\.js|notes\.md/)
  assert.doesNotMatch(prompts[0], /Use Russian/)
  assert.match(prompts[2], /^Use Russian\.[\s\S]+First note\n\nSecond note$/)
  assert.doesNotMatch(prompts[2], /START|END/)
  assert.deepEqual(progress, ['Summarizing Git diff 1/2', 'Summarizing Git diff 2/2', 'Writing commit message'])
  assert.deepEqual(drafts(), [{ type:'generated', root:state().root, previous, text:'Обновить график' }])
  mode = 'cancel'
  await generate()
  assert.equal(prompts.length, 1)
  assert.deepEqual(errors, [])
  mode = 'fail'
  await generate()
  assert.equal(prompts.length, 2)
  assert.match(errors.at(-1), /Agent unavailable/)
  mode = 'change'
  await generate()
  assert.match(errors.at(-1), /Changes updated/)
  assert.equal(drafts().length, 1)
  assert.equal(state().busy, false)
})

test('agent picker remembers the provider and sends only the selected index to its bundled CLI',
  { skip: process.platform === 'win32' }, async t => {
    const { root, git, write } = fixture()
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const uri = { fsPath: path.join(root, 'timeline.js') }
    const { sidebar, state, vscode, settings } = await setup(t, ['/other', root], {
      state: { indexChanges: [{ uri, originalUri: uri, status: 0 }] }
    })
    const selected = 'file://' + root
    sidebar.send({ type: 'select', root: selected })
    const platform = process.platform === 'darwin' ? 'macos' : 'linux'
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
    const codex = path.join(root, 'bin', platform + '-' + arch, 'codex')
    const claude = path.join(root, 'resources/native-binary/claude')
    for (const binary of [codex, claude]) {
      fs.mkdirSync(path.dirname(binary), { recursive: true })
      fs.writeFileSync(binary, `#!/bin/sh
input=$(cat)
case "$input" in *"const count = 3"*|*"palette.js"*) exit 2;; esac
case "$input" in
  "Summarize part 1/2"*"START"*) note=first;;
  "Summarize part 2/2"*"END"*) note=second;;
esac
if [ -n "$note" ]; then
  case "$1" in
    exec) echo "$note";;
    --print) printf '{"result":"%s","is_error":false}' "$note";;
  esac
  exit 0
fi
case "$input" in "Пиши по-русски.
Только заголовок."*) ;; *) exit 1;; esac
case "$input" in *"+const count = 2"*|*"first"*"second"*) ;; *) exit 3;; esac
case "$1" in
  exec) echo "Codex draft";;
  --print) echo '{"result":"Claude draft","is_error":false}';;
  *) exit 4;;
esac\n`, { mode: 0o755 })
    }
    vscode.extensions.getExtension = name =>
      ['anthropic.claude-code', 'openai.chatgpt'].includes(name) ? { extensionPath: root } : undefined
    vscode.workspace.getConfiguration = () => ({ get: () => 'Пиши по-русски.\nТолько заголовок.' })
    vscode.ProgressLocation = { Notification: 15 }
    vscode.window.withProgress = (options, run) => run({ report() {} }, { onCancellationRequested() {} })
    const send = type => sidebar.send({ type, root: selected, text: '', version: state().version })
    for (const [id, label, draft] of [['claude','Claude Code','Claude draft'], ['codex','Codex','Codex draft']]) {
      vscode.window.showQuickPick = items => {
        assert.deepEqual(items.filter(i => i.agent).map(i => i.label), ['Claude Code', 'Codex'])
        return items.find(i => i.label === label)
      }
      await send('agent')
      assert.equal(settings.get('commitAgent'), id)
      assert.equal(state().agent, label)
      for (const contents of ['const count = 2\n', 'START' + 'x'.repeat(65000) + 'END\n']) {
        write('timeline.js', contents)
        git('add', '--', 'timeline.js')
        write('timeline.js', 'const count = 3\n')
        await send('generate')
        assert.equal(sidebar.messages.findLast(m => m.type === 'generated').text, draft)
      }
    }
    fs.unlinkSync(codex)
    vscode.window.showQuickPick = items => {
      assert.deepEqual(items.filter(i => i.agent).map(i => i.label), ['Claude Code'])
      return undefined
    }
    await send('generate')
    assert.equal(sidebar.messages.filter(m => m.type === 'generated').length, 4)
    assert.equal(settings.get('commitAgent'), 'codex')
  })
