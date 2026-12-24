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
    const ready = send({ type: 'ready' })
    return { send, messages, ready }
  }
  const sidebar = connect('gitcrab.changes')
  const graph = connect('gitcrab.commitGraph')
  await Promise.all([sidebar.ready, graph.ready])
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

test('Pull All confirms once, uses each upstream and reports failures without using stale refs', async t => {
  const { root, git } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const remote of ['source', 'offline']) git('remote', 'add', remote, '.')
  const tip = git('rev-parse', 'HEAD')
  for (const [name, remote, target] of [['feat/timeline', 'source', 'release'], ['gone', 'source', 'deleted'],
    ['other', 'offline', 'branch'], ['stale', 'source', 'release']]) {
    if (name !== 'feat/timeline') git('branch', name, 'HEAD^')
    git('update-ref', 'refs/remotes/' + remote + '/' + target, tip)
    git('branch', '--set-upstream-to=' + remote + '/' + target, name)
  }
  const calls = []
  const { sidebar, state, vscode } = await setup(t, [root], {
    state: { remotes: [{ name: 'source' }, { name: 'offline' }] },
    fetch(...args) {
      calls.push(args)
      if (args[0] === 'offline') throw Error('Unavailable')
      if (args[0] === 'source') git('branch', '-f', 'stale', 'HEAD^2')
    },
    getRemoteRefs() { return [{ name: 'release', commit: tip }] }
  })
  let confirm = false, summary, rows
  vscode.ProgressLocation = { Notification: 15 }
  vscode.window.withProgress = (options, run) => run({ report() {} })
  vscode.window.showWarningMessage = async (text, options, button) => {
    if (options.modal) {
      assert.ok(options.detail.includes(root))
      if (confirm) return button
    } else {
      summary = text
      return options
    }
  }
  vscode.window.showQuickPick = items => { rows = Object.fromEntries(items.map(r => [r.label, r.description])) }
  const run = () => sidebar.send({ type: 'pullAll', root: state().root })
  await run()
  assert.deepEqual(calls, [])
  confirm = true
  await run()
  assert.deepEqual(calls, [['source'], ['.', tip + ':refs/heads/feat/timeline'], ['offline']])
  assert.match(summary, /1 updated, 0 up to date, 3 skipped, 1 failed/)
  assert.equal(rows.gone, 'Upstream missing')
  assert.equal(rows.stale, 'Branch changed')
  assert.equal(rows.other, 'Failed')
  assert.equal(state().busy, false)
})

test('Push follows the upstream even when VS Code reports missing or stale counts', async t => {
  const { root, git } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  git('remote', 'add', 'origin', '.')
  git('update-ref', 'refs/remotes/origin/release', 'HEAD^')
  git('branch', '--set-upstream-to=origin/release', 'main')
  const head = { name: 'main', commit: git('rev-parse', 'HEAD'), upstream: { remote: 'origin', name: 'release' } }
  const remotes = [{ name: 'origin' }]
  const { sidebar, state } = await setup(t, [root], {
    getCommit: () => ({}),
    state: { HEAD: head, remotes }
  })
  function count() {
    const { version, ahead } = state()
    return sidebar.messages.find(m => m.type === 'pushCount' && m.version === version)?.ahead ?? ahead
  }
  assert.equal(count(), 3)
  head.ahead = 0
  await sidebar.send({ type: 'ready' })
  assert.equal(count(), 3)
  git('update-ref', 'refs/remotes/origin/release', 'HEAD')
  head.ahead = 3
  await sidebar.send({ type: 'ready' })
  assert.equal(count(), 0)
  git('branch', '--unset-upstream', 'main')
  head.upstream = undefined
  remotes.push({ name: 'other' })
  await sidebar.send({ type: 'ready' })
  assert.equal(state().checkingPush, false)
  assert.equal(count(), 0)
})

test('Commit explains missing identity, preserves the draft and opens the author settings', async t => {
  const root = '/repos/app'
  const uri = { fsPath: root + '/app.js' }
  const failure = Object.assign(Error('Failed to execute git'), {
    gitCommand: 'config', exitCode: 1, stderr: '', gitErrorCode: 'NoUserNameConfigured'
  })
  const { sidebar, state, vscode } = await setup(t, [root], {
    state: { indexChanges: [{ uri, originalUri: uri, status: 0 }] },
    commit() { throw failure }
  })
  const commands = []
  let message, open
  vscode.commands.executeCommand = (...args) => commands.push(args)
  vscode.window.showErrorMessage = (text, ...buttons) => {
    message = text
    assert.ok(buttons.includes('Show Git Output'))
    if (open) return buttons[0]
  }
  const commit = () => sidebar.send({ type: 'commit', root: state().root, version: state().version, text: 'Edit app' })
  await commit()
  assert.match(message, /user\.name/)
  assert.deepEqual(commands, [])
  failure.gitErrorCode = 'NoUserEmailConfigured'
  open = true
  await commit()
  assert.match(message, /user\.email/)
  assert.deepEqual(commands, [['workbench.action.openSettings', '@ext:lkzcover.gitcrab author']])
  Object.assign(failure, { gitErrorCode: undefined, gitCommand: '-c', stdout: 'private hook output' })
  await commit()
  assert.match(message, /commit.*exit code 1/i)
  assert.deepEqual(commands.at(-1), ['git.showOutput'])
  assert.doesNotMatch(message, /private hook output/)
  failure.stderr = 'error: signing failed'
  await commit()
  assert.match(message, /signing failed/)
  assert.equal(state().busy, false)
  assert.ok(!sidebar.messages.some(m => m.type === 'committed'))
})

test('Commit applies confirmed author settings only to the selected repository', async t => {
  const root = '/repos/app'
  const uri = { fsPath: root + '/app.js' }
  const local = new Map()
  const commits = []
  const { sidebar, state, vscode } = await setup(t, ['/repos/other', root], {
    state: { indexChanges: [{ uri, originalUri: uri, status: 0 }] },
    getConfig(key) { return local.get(key) || '' },
    getGlobalConfig() { return '' },
    setConfig(key, value) {
      assert.equal(this.rootUri.fsPath, root)
      assert.ok(!local.has(key))
      local.set(key, value)
    },
    unsetConfig(key) { local.delete(key) },
    commit(text, options) { commits.push({ text, options, author: Object.fromEntries(local) }) }
  })
  await sidebar.send({ type: 'select', root: 'file://' + root })
  const values = { authorName: ' Alex Chen ', authorEmail: 'alex@example.org' }
  vscode.workspace.getConfiguration = (section, resource) => {
    assert.equal(resource.fsPath, root)
    return { get: key => values[key] }
  }
  vscode.window.setStatusBarMessage = () => {}
  let choice, prompts = 0
  vscode.window.showWarningMessage = (message, options, save) => {
    prompts++
    assert.ok(options.modal && options.detail.includes(root))
    assert.ok(options.detail.includes('user.email = ' + values.authorEmail))
    if (choice === 'save') return save
  }
  const commit = () => sidebar.send({ type: 'commit', root: state().root, version: state().version, text: 'Edit app' })
  await commit()
  assert.equal(local.size, 0)
  assert.equal(commits.length, 0)
  choice = 'save'
  await commit()
  assert.deepEqual(commits[0], { text: 'Edit app', options: { all: false, useEditor: false },
    author: { 'user.name': 'Alex Chen', 'user.email': 'alex@example.org' } })
  await commit()
  assert.equal(prompts, 2)
  values.authorName = ''
  values.authorEmail = 'new@example.org'
  await commit()
  assert.deepEqual(commits[2].author, { 'user.name': 'Alex Chen', 'user.email': 'new@example.org' })
  values.authorEmail = 'alternative@example.org'
  vscode.window.showWarningMessage = (message, options, save, skip) => skip
  await commit()
  assert.deepEqual(commits[3].author, commits[2].author)
  vscode.window.showWarningMessage = async (message, options, save) => {
    await sidebar.send({ type: 'ready' })
    return save
  }
  const errors = []
  vscode.window.showErrorMessage = message => errors.push(message)
  await commit()
  assert.match(errors[0], /Check staged changes/)
  assert.equal(commits.length, 4)
  assert.equal(local.get('user.email'), 'new@example.org')
})

async function loadBranches(sidebar, state) {
  const { root, version } = state()
  await sidebar.send({ type: 'branches', root, version })
  const response = sidebar.messages.findLast(m => m.type === 'branches')
  assert.equal(response.root, root)
  assert.equal(response.version, version)
  assert.equal(response.error, undefined)
  return response.rows
}

function branchRequest(state, type, { ref, commit }) {
  const { root, version } = state()
  return { type, root, version, ref, commit }
}

test('branch picker groups tracking, unlinked, remote-only and gone branches and validates actions against Git', async t => {
  const { root, git } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  git('remote', 'add', 'origin', '.')
  for (const name of ['main', 'feat/timeline', 'release', 'feature/remote', 'gone']) {
    git('update-ref', 'refs/remotes/origin/' + name, 'HEAD^')
  }
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  git('branch', '--set-upstream-to=origin/main', 'main')
  git('branch', '--track', 'review', 'origin/release')
  git('branch', '--track', 'old/topic', 'origin/gone')
  git('update-ref', '-d', 'refs/remotes/origin/gone')
  git('branch', 'scratch')
  const calls = []
  const { sidebar, state, commands, vscode } = await setup(t, [root], {
    state: { remotes: [{ name: 'origin' }] },
    deleteBranch(name, force) {
      calls.push([name, force])
      git('branch', force ? '-D' : '-d', name)
    },
    createBranch(...args) { calls.push(args) },
    setBranchUpstream(...args) { calls.push(args) }
  })
  vscode.commands.executeCommand = command => assert.equal(command, 'gitcrab.changes.focus')
  await commands['gitcrab.branch']()
  assert.ok(state().showBranches)
  let rows = await loadBranches(sidebar, state)
  const find = name => rows.find(b => b.name === name)
  assert.deepEqual(['local', 'remote', 'gone'].map(g => rows.filter(b => b.group === g).length), [4, 1, 1])
  assert.ok(find('main').current)
  assert.equal(find('main').ahead, 3)
  assert.equal(find('review').tracking, 'refs/remotes/origin/release')
  assert.equal(find('scratch').tracking, '')
  assert.equal(find('old/topic').group, 'gone')
  assert.deepEqual(find('feat/timeline').unlinked, ['origin'])
  assert.match(find('feat/timeline').subject, /Render timeline/)
  assert.ok(find('old/topic').deletable)
  assert.ok(!find('main').deletable)
  assert.ok(!find('origin/feature/remote').deletable)
  const errors = []
  vscode.window.showErrorMessage = message => errors.push(message)
  vscode.window.showWarningMessage = assert.fail
  for (const b of [find('main'), find('origin/feature/remote'), { ...find('scratch'), commit: 'stale' }]) {
    await sidebar.send({ ...branchRequest(state, 'deleteBranch', b), deletable: true })
  }
  assert.equal(errors.length, 3)
  assert.ok(errors.every(e => e.includes('Branch changed')))
  const remove = () => sidebar.send(branchRequest(state, 'deleteBranch', find('feat/timeline')))
  vscode.window.showWarningMessage = () => undefined
  await remove()
  assert.deepEqual(calls, [])
  vscode.window.showWarningMessage = (message, opts, label) => {
    assert.match(message, /feat\/timeline/)
    assert.ok(opts.modal && opts.detail.includes(root))
    assert.equal(sidebar.messages.at(-1).type, 'busy')
    return label
  }
  await remove()
  assert.deepEqual(calls, [['feat/timeline', false]])
  assert.equal(state().showBranches, false)
  rows = await loadBranches(sidebar, state)
  assert.equal(find('feat/timeline'), undefined)
  assert.equal(find('origin/feat/timeline').group, 'remote')
  assert.equal(rows.filter(b => b.group === 'remote').length, 2)
  vscode.window.showInputBox = opts => opts.value
  await sidebar.send(branchRequest(state, 'switchBranch', find('origin/feat/timeline')))
  assert.ok(sidebar.messages.some(m => m.type === 'branchSwitched' && m.root === state().root))
  assert.deepEqual(calls.slice(1), [['feat/timeline', true, 'refs/remotes/origin/feat/timeline'],
    ['feat/timeline', 'refs/remotes/origin/feat/timeline']])
})

test('branch picker requires a second confirmation for unmerged commits and rechecks the tip', async t => {
  const { root, git } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const tip = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'Unmerged')
  git('branch', 'wip', tip)
  const deletes = [], errors = []
  const { sidebar, state, commands, vscode } = await setup(t, [root], {
    deleteBranch(...args) { deletes.push(args) }
  })
  vscode.window.showErrorMessage = text => errors.push(text)
  const wip = (await loadBranches(sidebar, state)).find(b => b.name === 'wip')
  const remove = () => sidebar.send(branchRequest(state, 'deleteBranch', wip))
  const warnings = []
  let confirm
  vscode.window.showWarningMessage = (message, opts, label) => {
    warnings.push(message)
    if (label === 'Delete Local Branch') return label
    assert.equal(label, 'Force Delete Local Branch')
    assert.ok(opts.detail.includes(tip.slice(0, 12)))
    return confirm?.(label)
  }
  await remove()
  assert.match(warnings[1], /not fully merged into HEAD/)
  assert.deepEqual(deletes, [])
  confirm = label => label
  await remove()
  assert.deepEqual(deletes, [['wip', true]])
  confirm = label => {
    git('branch', '-f', 'wip', 'HEAD')
    return label
  }
  await remove()
  assert.deepEqual(deletes, [['wip', true]])
  assert.match(errors[0], /Branch changed/)
})

test('branch deletion stops if a worktree takes the branch or the repository closes during confirmation', async t => {
  const { root, git } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const roots = [root], errors = []
  const { sidebar, state, commands, vscode } = await setup(t, roots, { deleteBranch: assert.fail, checkout: assert.fail })
  vscode.window.showErrorMessage = text => errors.push(text)
  for (const name of ['linked', 'closed']) {
    git('branch', name)
    const item = (await loadBranches(sidebar, state)).find(b => b.name === name)
    vscode.window.showWarningMessage = (message, opts, label) => {
      if (name === 'linked') git('worktree', 'add', '-q', path.join(root, 'other'), name)
      else roots.pop()
      return label
    }
    await sidebar.send(branchRequest(state, 'deleteBranch', item))

  }
  assert.match(errors[0], /Branch changed or in use/)
  assert.match(errors[1], /Repository changed/)
})

test('rebase commands validate the graph, target, workspace and confirmation before writing', async t => {
  const { root, git } = fixture()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const hash = git('rev-parse', 'feat/timeline')
  const HEAD = { name: 'main', commit: git('rev-parse', 'HEAD') }
  const errors = [], calls = [], indexChanges = []
  const remote = { name: 'origin/topic', type: 1, commit: hash }
  const { vscode, graph, sidebar, commands, state } = await setup(t, [root], {
    state: { HEAD, indexChanges },
    getCommit: () => ({ message: 'sample' }),
    getRefs: ({ pattern }) => pattern === 'refs/heads/' ? [{ name: 'topic', commit: hash }] : [remote],
    rebase: target => calls.push(target)
  })
  await graph.ready
  const { graphId } = graph.messages.find(m => m.type === 'rows')
  const context = { hash, graphId }
  const run = commands['gitcrab.rebaseOn']
  vscode.workspace.textDocuments = []
  vscode.window.showErrorMessage = error => errors.push(error)
  vscode.window.setStatusBarMessage = () => {}
  vscode.window.showQuickPick = items => items.find(i => i.description === 'Remote')
  vscode.window.showWarningMessage = () => undefined
  await run(context)
  await run({ hash, graphId: 'old' })
  await run({ hash: '--abort', graphId })
  assert.equal(errors.filter(e => e.includes('Graph changed')).length, 2)
  vscode.window.showWarningMessage = (message, opts, action) => {
    assert.match(message, /Rebase main onto origin\/topic/)
    assert.ok(opts.modal && opts.detail.includes(root))
    remote.commit = 'moved'
    return action
  }
  await run(context)
  assert.match(errors.at(-1), /Target branch moved/)
  remote.commit = hash
  vscode.window.showWarningMessage = (message, opts, action) => {
    const uri = { fsPath: path.join(root, 'notes.md') }
    indexChanges.push({ uri, originalUri: uri, status: 0 })
    return action
  }
  await run(context)
  assert.match(errors.at(-1), /Commit or stash/)
  indexChanges.pop()
  vscode.workspace.textDocuments.push({ isDirty: true, uri: { scheme: 'file', fsPath: path.join(root, 'notes.md') } })
  await run(context)
  assert.match(errors.at(-1), /unsaved edits/)
  vscode.workspace.textDocuments.pop()
  assert.deepEqual(calls, [])
  vscode.window.showWarningMessage = (message, opts, action) => {
    assert.equal(sidebar.messages.findLast(m => ['state', 'busy'].includes(m.type)).type, 'busy')
    assert.equal(opts.detail.includes('Copilot'), action === 'Rebase On with AI')
    return action
  }
  await run(context)
  await commands['gitcrab.rebaseOnWithAI'](context)
  assert.deepEqual(calls, [hash, hash])
  assert.equal(state().busy, false)
  assert.equal(errors.length, 5)
})

test('conflict staging cannot stage the original markers over an unsaved resolution', async t => {
  const uri = { fsPath: '/repos/demo/file.txt', toString: () => 'file:///repos/demo/file.txt' }
  const staged = []
  const { sidebar, state, vscode } = await setup(t, ['/repos/demo'], {
    state: { mergeChanges: [{ uri, originalUri: uri }] }, add: paths => staged.push(paths)
  })
  const doc = { uri, isDirty: true }
  vscode.workspace.textDocuments = [doc]
  vscode.window.showWarningMessage = () => 'Stage'
  vscode.window.showErrorMessage = message => assert.match(message, /Save your conflict resolution/)
  const stage = () => sidebar.send({ type: 'stage', group: 'conflicts', file: 'file.txt',
    root: state().root, version: state().version })
  await stage()
  assert.deepEqual(staged, [])
  doc.isDirty = false
  await stage()
  assert.deepEqual(staged, [[uri.fsPath]])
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
    checkout(name) { checkouts.push([this.rootUri.fsPath, name]) }
  })
  sidebar.send({ type: 'select', root: state().repos.find(r => r.path === nested).root })
  vscode.commands.executeCommand = (command, uri, newWindow) => opened.push([command, uri.fsPath, newWindow])
  vscode.window.showInformationMessage = (message, options, open) => {
    assert.equal(options.detail, tree)
    return open
  }
  vscode.window.showWarningMessage = (message, options) => warnings.push(options.detail)
  async function choose() {
    const item = (await loadBranches(sidebar, state)).find(b => b.name === branch)
    await sidebar.send(branchRequest(state, 'switchBranch', item))
    return item
  }
  let item = await choose()
  assert.ok(!item.worktree.prunable)
  assert.ok(!item.deletable)
  assert.equal(item.worktree.path, tree)
  assert.deepEqual(opened, [['vscode.openFolder', tree, true]])
  fs.rmSync(tree, { recursive: true })
  item = await choose()
  assert.ok(item.worktree.prunable)
  assert.ok(!item.deletable)
  assert.ok(warnings[0].includes(nested) && warnings[0].includes(tree))
  assert.match(warnings[0], /git worktree prune --dry-run --verbose/)
  assert.deepEqual(checkouts, [])
  assert.match(git('-C', nested, 'worktree', 'list', '--porcelain'), /prunable/)
  git('-C', nested, 'worktree', 'prune')
  item = await choose()
  assert.ok(item.deletable)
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
