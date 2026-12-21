const vscode = require('vscode')
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { reader, workingSet } = require('./git')
const { branchItems, deleteLocal } = require('./branches')
const pullAll = require('./pull')
const { availableAgents, commitPrompt, directDiffLimit, summarizeDiff, runAgent } = require('./agents')
const { rebase } = require('./rebase')
const { Uri, window, workspace, commands } = vscode

async function discardChange(repo, entry, ui = vscode) {
  if (!entry || entry.group !== 'changes' || !entry.file) throw Error('Select one unstaged file.')
  const { file, status } = entry
  const uri = Uri.joinPath(repo.rootUri, file)
  const untracked = status === '?'
  const deleted = status === 'D'
  const changed = 'File changed. Review the latest changes and try again.'
  async function snapshot() {
    if (ui.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.toString() === uri.toString())) {
      throw Error('Save or undo unsaved edits in ' + file + ' first.')
    }
    const stat = await fs.promises.lstat(uri.fsPath).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (deleted !== !stat) throw Error(changed)
    if (!stat) return
    if (!stat.isFile() && !stat.isSymbolicLink()) throw Error('Only individual files can be discarded.')
    return [stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join(':')
  }

  const before = await snapshot()
  const label = untracked ? 'Move to Trash' : deleted ? 'Restore File' : 'Discard Changes'
  const detail = untracked ? 'This file is untracked. Git cannot restore it from the index.' :
    deleted ? 'Restore this file from the Git index. Staged changes will be kept.' :
    'Unstaged edits to this file will be lost. Staged changes will be kept.'
  const choice = await ui.window.showWarningMessage(label + ' — ' + file + '?', {
    modal: true, detail: repo.rootUri.fsPath + '\n\n' + detail
  }, label)
  if (choice !== label) return

  await repo.status()
  const current = workingSet(repo).find(f => f.group === 'changes' && f.file === file)
  if (current?.status !== status || current.old !== entry.old || await snapshot() !== before) throw Error(changed)
  if (untracked) {
    await ui.workspace.fs.delete(uri, { recursive: false, useTrash: true })
    await repo.status()
  } else {
    // Restoring from the index preserves the staged part of a partially staged file.
    await repo.restore([uri.fsPath], { staged: false })
  }
}

async function configureAuthor(repo, check, ui = vscode) {
  const config = ui.workspace.getConfiguration('gitcrab', repo.rootUri)
  const changes = []
  for (const [field, key] of [['authorName', 'user.name'], ['authorEmail', 'user.email']]) {
    const setting = config.get(field)
    const value = typeof setting === 'string' ? setting.trim() : ''
    if (!value) continue
    if (/[<>\r\n\0]/.test(value) || (field === 'authorEmail' && !/^[^@\s]+@[^@\s]+$/.test(value)))
      throw Error('Check gitcrab.' + field + ' in Settings. Enter a valid ' + key + ' without angle brackets.')
    const local = await repo.getConfig(key)
    const current = local || await repo.getGlobalConfig(key)
    if (value !== current) changes.push({ key, value, local })
  }
  if (!changes.length) return true

  check()
  const save = 'Save and Commit'
  const skip = 'Use Current Git Settings'
  const detail = [repo.rootUri.fsPath, '', ...changes.map(({ key, value }) => key + ' = ' + value),
    '', 'These settings will also apply to future commits from other Git clients in this repository.']
  const choice = await ui.window.showWarningMessage('Save Git author settings for this repository?', {
    modal: true, detail: detail.join('\n')
  }, save, skip)
  if (choice !== save) return choice === skip

  for (const { key, value, local } of changes) {
    const failed = Error('Could not save ' + key + '. Check the repository’s Git configuration and try again.')
    if (await repo.getConfig(key) !== local) throw failed
    check()
    // vscode.git uses git config --add. Remove an old local value to avoid duplicates.
    if (local) {
      await repo.unsetConfig(key)
      if (await repo.getConfig(key)) throw failed
    }
    try {
      await repo.setConfig(key, value)
      if (await repo.getConfig(key) !== value) throw failed
    } catch (error) {
      if (local && !await repo.getConfig(key)) await repo.setConfig(key, local)
      throw error
    }
  }
  return true
}

async function activate(context) {
  const api = (await vscode.extensions.getExtension('vscode.git').activate()).getAPI(1)
  const keep = item => context.subscriptions.push(item)
  const id = repo => repo?.rootUri.toString()
  const git = repo => reader(api.git.path, repo.rootUri.fsPath)
  const selectedAgent = () => context.globalState.get('commitAgent', 'copilot')
  const active = () => window.activeTextEditor?.document.uri
  const name = repo => path.basename(repo.rootUri.fsPath)
  const repoOrder = new Intl.Collator(undefined, { sensitivity: 'accent', numeric: true })

  async function report(error, action) {
    const { gitErrorCode, gitCommand, exitCode } = error
    let message = String(error.stderr || '').trim() || error.message || String(error)
    const generic = /^Failed to execute git$/i.test(message)
    if (gitErrorCode === 'NoUserNameConfigured' || gitErrorCode === 'NoUserEmailConfigured') {
      const field = gitErrorCode === 'NoUserNameConfigured' ? 'Author Name (user.name)' : 'Author Email (user.email)'
      const settings = 'Open Author Settings'
      const choice = await window.showErrorMessage('GitCrab · Commit failed because ' + field +
        ' is missing. Set your name and email, then click Commit staged again.', settings, 'Show Git Output')
      if (choice === settings) return commands.executeCommand('workbench.action.openSettings', '@ext:lkzcover.gitcrab author')
      if (choice === 'Show Git Output') return commands.executeCommand('git.showOutput')
      return
    }
    if (generic) {
      const command = action === 'commit' ? 'commit' : gitCommand
      const label = /^[a-z][a-z-]*$/.test(command || '') ? 'git ' + command : 'Git'
      const reason = [gitErrorCode, Number.isInteger(exitCode) && 'exit code ' + exitCode].filter(Boolean)
      message = label + ' failed' + (reason.length ? ' (' + reason.join(', ') + ')' : '') + '. Check Git Output for details.'
    }
    const text = 'GitCrab · ' + message.trim().slice(0, 1800)
    if (!gitErrorCode && !gitCommand && !generic) return window.showErrorMessage(text)
    const show = 'Show Git Output'
    if (await window.showErrorMessage(text, show) === show) await commands.executeCommand('git.showOutput')
  }

  let selectedRoot, sidebar, busy, generation = 0, timer
  const histories = new Map()
  let graphView, pendingGraph, pendingBranches
  const media = Uri.joinPath(context.extensionUri, 'media')

  function render(webview, page) {
    webview.options = { enableScripts: true, localResourceRoots: [media] }
    const nonce = crypto.randomBytes(18).toString('base64')
    webview.html = fs.readFileSync(path.join(media.fsPath, page + '.html'), 'utf8')
      .replaceAll('{{source}}', webview.cspSource)
      .replaceAll('{{media}}', webview.asWebviewUri(media).toString())
      .replaceAll('{{nonce}}', nonce)
  }

  keep(workspace.registerTextDocumentContentProvider('gitcrab-empty', { provideTextDocumentContent: () => '' }))

  function diff(repo, entry, base, tip, label) {
    const uri = Uri.joinPath(repo.rootUri, entry.file)
    const original = Uri.joinPath(repo.rootUri, entry.old)
    const blank = uri.with({ scheme: 'gitcrab-empty' })
    const left = ['A', '?'].includes(entry.status) || base == null ? blank : api.toGitUri(original, base)
    const right = entry.status === 'D' ? blank : tip == null ? uri : api.toGitUri(uri, tip)
    return commands.executeCommand('vscode.diff', left, right,
      path.basename(entry.file) + '  ·  ' + label, { preview: true })
  }

  // VS Code can return a fresh wrapper for the same repository on each API call.
  function current(repos = api.repositories) {
    const selected = repos.find(r => id(r) === selectedRoot)
    if (selected) return selected
    const fallback = (active() && api.getRepository(active())) || repos[0]
    selectedRoot = id(fallback)
    return fallback
  }

  function pushRemote(head, remotes) {
    return head?.upstream?.remote || (remotes.length === 1 ? remotes[0].name : undefined)
  }

  async function refresh() {
    const repos = api.repositories
    const repo = current(repos)
    graphView?.sync()
    const version = ++generation
    if (!sidebar?.visible) return
    const head = repo?.state.HEAD
    const remotes = repo?.state.remotes || []
    const target = pushRemote(head, remotes)
    const checkingPush = !!(head?.commit && head.name && target && remotes.length)
    const files = repo ? workingSet(repo) : []
    const data = { type: 'state', version, root: id(repo), busy: !!busy, generating: busy === 'generate', files,
      agent: availableAgents(vscode.extensions).find(a => a.id === selectedAgent())?.label,
      repos: repos.map(r => ({ root: id(r), name: name(r), path: r.rootUri.fsPath }))
        .sort((a, b) => repoOrder.compare(a.name, b.name) || a.path.localeCompare(b.path)),
      branch: head?.name || head?.commit?.slice(0, 8) || 'HEAD', showBranches: !!repo && pendingBranches === id(repo),
      checkingPush, ahead: checkingPush ? head.ahead || 0 : 0, behind: head?.behind || 0,
      remote: !!remotes.length, upstream: !!head?.upstream }
    sidebar.webview.postMessage(data)
    if (head?.commit) {
      const source = git(repo)
      const send = message => {
        if (version === generation) sidebar?.webview.postMessage(message)
      }
      await Promise.all([
        source.history(6).then(
          rows => send({ type: 'recent', rows }),
          e => send({ type: 'recent', error: e.message })
        ),
        checkingPush && source.pushCount(head, target).catch(() => data.ahead)
          .then(ahead => send({ type: 'pushCount', version, ahead }))
      ])
    } else sidebar.webview.postMessage({ type: 'recent', rows: [] })
  }

  async function switchBranch(repo, label) {
    // A worktree can be added or removed while the picker is open.
    const tree = (await git(repo).worktrees()).get(label)
    if (id(current()) !== id(repo)) throw Error('Repository changed. Retry switching branches.')
    if (label === repo.state.HEAD?.name) return
    if (!tree) {
      await repo.checkout(label)
      return true
    }

    if (tree.prunable) {
      await window.showWarningMessage('Git still reserves ' + label + ' for a missing worktree.', {
        modal: true, detail: tree.path + '\n\nIn ' + repo.rootUri.fsPath +
          ', run git worktree prune --dry-run --verbose to review stale entries. ' +
          'Only run git worktree prune if all listed worktrees are permanently gone.'
      })
      return
    }
    const open = 'Open in New Window'
    const choice = await window.showInformationMessage(label + ' is checked out in another worktree.', {
      modal: true, detail: tree.path
    }, open)
    if (choice === open) await commands.executeCommand('vscode.openFolder', Uri.file(tree.path), true)
  }

  async function branch(repo, action) {
    if (action === 'create') {
      const value = await window.showInputBox({ title: 'Create and switch to branch', prompt: name(repo),
        validateInput: s => !s.trim() || s.startsWith('-') || s !== s.trim() ? 'Enter a valid branch name' : undefined })
      if (value) await repo.createBranch(value, true)
      return
    }
    if (action === 'compare') {
      const [refs, remote] = await Promise.all([
        repo.getRefs({ pattern: 'refs/heads/' }), repo.getRefs({ pattern: 'refs/remotes/' })
      ])
      const pick = await window.showQuickPick([...refs, ...remote].filter(ref =>
        ref.name && !ref.name.endsWith('/HEAD') && ref.commit && !ref.name.startsWith('-')
      ).map(ref => ({
        label: ref.name, ref, description: ref.type === 1 ? 'Remote' : ref.name === repo.state.HEAD?.name ? 'Current' : 'Local'
      })), { title: name(repo), placeHolder: 'Compare branch → HEAD' })
      if (!pick) return
      const head = repo.state.HEAD?.commit
      if (!head) throw Error('No commits yet')
      return openGraph(repo, { hash: head, base: pick.ref.commit, baseName: pick.label })
    }
  }

  async function sendBranches(repo, version) {
    pendingBranches = undefined
    const message = { type: 'branches', root: id(repo), version }
    try {
      message.rows = await branchItems(repo, git(repo))
    } catch (error) {
      message.error = error.message
    }
    if (version === generation && id(current()) === id(repo)) sidebar?.webview.postMessage(message)
  }

  async function branchAction(repo, message) {
    const check = () => {
      if (id(current()) !== id(repo)) throw Error('Repository changed. Reopen the branch list.')
    }
    // Resolve the ref from Git. Never trust a webview-supplied branch name or permissions.
    const source = git(repo)
    const changed = Error('Branch changed or in use. Review the branch list and try again.')
    async function resolve() {
      const pick = (await branchItems(repo, source)).find(b => b.ref === message.ref)
      check()
      if (!pick || pick.commit !== message.commit || pick.current) throw changed
      return pick
    }
    const pick = await resolve()
    if (message.type === 'deleteBranch') {
      if (!pick.deletable) throw changed
      return deleteLocal(repo, source, pick, check, window)
    }
    if (pick.group === 'remote') {
      const value = await window.showInputBox({ title: 'Create local branch from ' + pick.name, value: pick.localName,
        validateInput: s => !s.trim() || s.startsWith('-') || s !== s.trim() ? 'Invalid name' : undefined })
      if (!value) return
      await resolve()
      await repo.createBranch(value, true, pick.ref)
      await repo.setBranchUpstream(value, pick.ref)
    } else if (!await switchBranch(repo, pick.name)) return
    check()
    sidebar?.webview.postMessage({ type: 'branchSwitched', root: id(repo) })
  }

  async function pullBranches(repo) {
    const confirm = 'Pull All'
    const choice = await window.showWarningMessage('Fast-forward all local branches with a remote upstream?', {
      modal: true, detail: repo.rootUri.fsPath + '\n\nSkip diverged branches, branches in other worktrees ' +
        'and the current branch if it has local changes. No merges or rebases.'
    }, confirm)
    if (choice !== confirm) return
    const active = () => id(current()) === id(repo)
    const unsaved = () => workspace.textDocuments.some(doc =>
      doc.isDirty && doc.uri.scheme === 'file' && id(api.getRepository(doc.uri)) === id(repo))
    const results = await window.withProgress({
      location: vscode.ProgressLocation.Notification, title: 'GitCrab · Pull All'
    }, progress => pullAll(repo, git(repo), { active, unsaved, progress: message => progress.report({ message }) }))
    if (active()) graphView?.sync(true)
    const count = status => results.filter(row => row.status === status).length
    const updated = count('Updated'), unchanged = count('Up to date'), failed = count('Failed')
    const skipped = results.length - updated - unchanged - failed
    const summary = 'Pull All · ' + name(repo) + ' · ' + updated + ' updated, ' + unchanged + ' up to date, ' +
      skipped + ' skipped' + (failed ? ', ' + failed + ' failed' : '')
    const details = 'Show Details'
    const notification = failed ? window.showWarningMessage(summary, details) : window.showInformationMessage(summary, details)
    notification.then(choice => {
      if (choice === details) window.showQuickPick(results.map(row => ({
        label: row.name, description: row.status, detail: row.detail
      })), { title: summary, matchOnDescription: true, placeHolder: 'Filter by branch or result' })
    })
  }

  async function remote(repo, action) {
    if (action === 'pullAll') return pullBranches(repo)
    if (action === 'fetch') return repo.fetch()
    const head = repo.state.HEAD
    if (!head?.name) throw Error('Switch to a branch first')
    if (action === 'pull') {
      if (!head.upstream) throw Error('This branch has no upstream')
      if (await window.showWarningMessage('Pull into ' + head.name + '?', { modal: true }, 'Pull')) {
        if (repo.state.HEAD?.name !== head.name) throw Error('Branch changed. Retry pull.')
        await repo.pull()
      }
      return
    }
    const remotes = repo.state.remotes
    const target = pushRemote(head, remotes) || await window.showQuickPick(remotes.map(r => r.name))
    if (!target) return
    const dest = head.upstream?.name || head.name
    if (!await window.showWarningMessage('Push ' + head.name + ' to ' + target + '/' + dest + '?',
      { modal: true }, 'Push')) return
    if (repo.state.HEAD?.commit !== head.commit || repo.state.HEAD?.name !== head.name) throw Error('Branch changed. Retry push.')
    await repo.push(target, 'refs/heads/' + head.name + ':refs/heads/' + dest, !head.upstream)
  }

  async function chooseAgent(conflicts = false) {
    const agents = availableAgents(vscode.extensions)
    if (conflicts && !agents.length) throw Error('Enable GitHub Copilot, Claude Code or Codex to resolve conflicts.')
    const items = agents.map(agent => ({
      label: agent.label, description: agent.id === selectedAgent() ? 'Current' : '',
      detail: agent.binary ? 'Use the bundled CLI' : 'Use GitHub Copilot in VS Code',
      agent
    }))
    if (!conflicts) items.push({ label: '$(settings-gear) Configure Commit Message Prompt…', alwaysShow: true })
    const pick = await window.showQuickPick(items, {
      title: conflicts ? 'GitCrab · Resolve rebase conflicts' : 'GitCrab · Commit message agent',
      placeHolder: agents.length ? 'Choose an agent for this VS Code profile' : 'Enable GitHub Copilot, Claude Code or Codex to generate messages'
    })
    if (!pick) return
    if (!pick.agent) {
      await commands.executeCommand('workbench.action.openSettings', '@id:gitcrab.commitMessagePrompt')
      return
    }
    await context.globalState.update('commitAgent', pick.agent.id)
    return pick.agent
  }

  async function copilotMessage(repo) {
    const command = 'github.copilot.git.generateCommitMessage'
    // Copilot writes its result to the selected repository's Source Control input.
    const box = repo.inputBox
    const original = box.value
    try {
      await commands.executeCommand(command, repo.rootUri)
    } catch (error) {
      if (!(await commands.getCommands()).includes(command))
        throw Error('Enable GitHub Copilot and sign in to generate commit messages.')
      throw error
    }
    const text = box.value
    if (!text.trim() || text === original) {
      window.setStatusBarMessage('GitCrab · No new Copilot commit message. Check Copilot sign-in and availability.', 6000)
      return
    }
    box.value = original
    return text
  }

  async function copilotPrompt(prompt, token) {
    // The Source Control command does not accept a custom prompt.
    const [model] = await vscode.lm.selectChatModels({ vendor: 'copilot' })
    if (!model) throw Error('No Copilot chat model available. Check Copilot sign-in and model access.')
    const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)], {}, token)
    let text = ''
    for await (const part of response.text) text += part
    if (!text.trim()) throw Error('Copilot returned an empty response.')
    return text.trim()
  }

  async function generateMessage(repo, previous, files) {
    const agent = availableAgents(vscode.extensions).find(a => a.id === selectedAgent()) || await chooseAgent()
    if (!agent) return
    if (previous.trim()) {
      const replace = 'Generate and Replace'
      if (await window.showWarningMessage('Replace the GitCrab draft with a message from ' + agent.label + '?',
        { modal: true, detail: repo.rootUri.fsPath }, replace) !== replace) return
    }
    if (id(current()) !== id(repo) || repo.state.mergeChanges.length) return
    const head = repo.state.HEAD
    const active = () => id(current()) === id(repo) && !repo.state.mergeChanges.length &&
      head?.commit === repo.state.HEAD?.commit && head?.name === repo.state.HEAD?.name
    const value = workspace.getConfiguration('gitcrab', repo.rootUri).get('commitMessagePrompt')
    const instructions = typeof value === 'string' ? value.trim() : ''
    let text
    if (agent.id === 'copilot' && !instructions) {
      text = await copilotMessage(repo)
    } else {
      const source = git(repo)
      const diff = await source.commitDiff(files)
      const ask = (prompt, token) => agent.id === 'copilot' ? copilotPrompt(prompt, token) : runAgent(agent, prompt, token)
      if (!active()) return
      if (diff.length <= directDiffLimit) {
        text = await ask(commitPrompt(diff, instructions))
      } else {
        text = await window.withProgress({
          location: vscode.ProgressLocation.Notification, title: 'GitCrab · ' + agent.label, cancellable: true
        }, async (progress, token) => {
          const request = prompt => {
            if (token.isCancellationRequested || !active()) throw new vscode.CancellationError()
            return ask(prompt, token)
          }
          try {
            const summary = await summarizeDiff(diff, request, message => progress.report({ message }))
            progress.report({ message: 'Writing commit message' })
            const draft = await request(commitPrompt(summary, instructions, true))
            if (token.isCancellationRequested || !active()) return
            if (diff !== await source.commitDiff(workingSet(repo)))
              throw Error('Changes updated during generation. Generate the message again.')
            return token.isCancellationRequested ? undefined : draft
          } catch (error) {
            if (!token.isCancellationRequested && active()) throw error
          }
        })
      }
    }
    if (!text) return
    if (!active()) return
    sidebar?.webview.postMessage({ type: 'generated', root: id(repo), previous, text })
  }

  async function exclusive(type, run) {
    if (busy) return
    busy = type
    sidebar?.webview.postMessage({ type: 'busy', generating: type === 'generate' })
    try {
      return await run()
    } finally {
      busy = undefined
      refresh()
    }
  }

  async function action(repo, message) {
    const { type, file, group } = message
    const files = workingSet(repo)
    const entry = files.find(f => f.group === group && f.file === file)
    if (type === 'graph') return openGraph(repo, { hash: message.hash })
    if (type === 'refresh') return repo.status()
    if (type === 'open' || type === 'diff') {
      if (!entry) return refresh()
      if (type === 'open' || group === 'conflicts') return window.showTextDocument(Uri.joinPath(repo.rootUri, file))
      return group === 'staged' ? diff(repo, entry, 'HEAD', '', 'HEAD → Index') :
        diff(repo, entry, '', null, 'Index → Working tree')
    }
    return exclusive(type, async () => {
      if (type === 'agent') return await chooseAgent()
      if (type === 'switchBranch' || type === 'deleteBranch') return await branchAction(repo, message)
      if (type === 'create' || type === 'compare') await branch(repo, type)
      if (['push', 'pull', 'pullAll', 'fetch'].includes(type)) await remote(repo, type)
      if (['discard', 'stage', 'unstage', 'generate'].includes(type) && message.version !== generation)
        throw Error('Changes refreshed. Try again.')
      if (type === 'generate' && typeof message.text === 'string' && files.length && !repo.state.mergeChanges.length)
        return await generateMessage(repo, message.text, files)
      if (type === 'discard') return await discardChange(repo, entry)
      if (type === 'stage' || type === 'unstage') {
        const list = file == null ? files.filter(f => f.group === group) : entry ? [entry] : []
        if (!list.length || (type === 'unstage') !== (group === 'staged')) return
        if (group === 'conflicts') {
          if (!file || await window.showWarningMessage('Mark ' + file + ' as resolved?', { modal: true }, 'Stage') !== 'Stage') return
          const uri = Uri.joinPath(repo.rootUri, file)
          if (workspace.textDocuments.some(doc => doc.isDirty && doc.uri.toString() === uri.toString()))
            throw Error('Save your conflict resolution before staging ' + file + '.')
          if (id(current()) !== id(repo) || message.version !== generation) throw Error('Changes refreshed. Try again.')
        }
        const paths = list.flatMap(f => f.status === 'R' ? [f.old, f.file] : [f.file])
          .map(p => path.join(repo.rootUri.fsPath, p))
        if (type === 'stage') await repo.add(paths)
        else await repo.revert(paths)
      }
      if (type === 'commit') {
        const check = () => {
          if (id(current()) !== id(repo) || message.version !== generation ||
            !repo.state.indexChanges.length || repo.state.mergeChanges.length)
            throw Error('Check staged changes before committing.')
        }
        check()
        const text = message.text?.trim()
        if (!text || !await configureAuthor(repo, check)) return
        check()
        await repo.commit(text, { all: false, useEditor: false })
        sidebar?.webview.postMessage({ type: 'committed', root: id(repo), text: message.text })
        window.setStatusBarMessage('$(check) Committed to ' + (repo.state.HEAD?.name || 'HEAD'), 4000)
      }
    })
  }

  keep(window.registerWebviewViewProvider('gitcrab.changes', {
    resolveWebviewView(view) {
      sidebar = view
      view.onDidDispose(() => { if (view === sidebar) sidebar = undefined })
      view.onDidChangeVisibility(refresh)
      view.webview.onDidReceiveMessage(m => {
        if (view !== sidebar) return
        if (m.type === 'select') {
          pendingBranches = undefined
          if (!busy && api.repositories.some(r => id(r) === m.root)) selectedRoot = m.root
          return refresh()
        }
        const repo = current()
        if (!repo || m.type === 'ready' || m.root !== id(repo)) return refresh()
        if (m.type === 'branches') return sendBranches(repo, m.version)
        return action(repo, m).catch(error => report(error, m.type))
      })
      render(view.webview, 'changes')
    }
  }))

  async function openGraph(repo, options) {
    selectedRoot = id(repo)
    pendingGraph = options
    await commands.executeCommand('gitcrab.commitGraph.focus')
    graphView?.sync()
  }

  keep(window.registerWebviewViewProvider('gitcrab.commitGraph', {
    resolveWebviewView(view) {
      const controller = connectGraph(view)
      graphView = controller
      view.onDidChangeVisibility(controller.sync)
      view.onDidDispose(() => {
        if (graphView === controller) graphView = undefined
      })
    }
  }, { webviewOptions: { retainContextWhenHidden: true } }))

  function fileHistory(repo, file) {
    const key = JSON.stringify([id(repo), file])
    const existing = histories.get(key)
    if (existing) {
      existing.panel.reveal()
      return existing.load()
    }
    const panel = window.createWebviewPanel('gitcrab.fileHistory', 'History · ' + path.basename(file),
      vscode.ViewColumn.Active, { retainContextWhenHidden: true })
    histories.set(key, { panel, load: connectGraph(panel, repo, file).load })
    panel.onDidDispose(() => histories.delete(key))
    keep(panel)
  }

  function connectGraph(view, repo, file) {
    const web = view.webview
    let source = repo && git(repo)
    let limit = 150, all = !file, rows = [], comparison, request = 0, selection = 0
    let ready = false, disposed = false, head, graphId
    const failed = e => !disposed && web.postMessage({ type: 'error', text: e.message })

    function sync(force = false) {
      if (force === true) head = undefined
      if (!ready || disposed || !view.visible || file) return
      const next = current()
      const changed = id(next) !== id(repo)
      repo = next
      const revision = [repo?.state.HEAD?.name, repo?.state.HEAD?.commit].join(':')
      if (!changed && head === revision && !pendingGraph) return
      head = revision
      const options = pendingGraph || {}
      pendingGraph = undefined
      if (changed) {
        source = repo && git(repo)
        limit = 150
        all = true
        rows = []
      }
      if (!repo) {
        request++
        selection++
        comparison = undefined
        return web.postMessage({ type: 'rows', rows: [], repo: 'Open a Git repository', all: true, reset: true })
      }
      return load({ ...options, reset: changed || !!options.hash })
    }

    async function inspect(hash, base, baseName) {
      const row = rows.find(r => r.hash === hash)
      if (!row || (base && !baseName && !rows.some(r => r.hash === base))) return
      const token = ++selection
      comparison = undefined
      const parent = base || row.parents[0]
      const [files, commit] = await Promise.all([source.changes(parent, row.hash), repo.getCommit(row.hash)])
      if (token !== selection) return
      comparison = { files, parent, hash }
      web.postMessage({ type: 'details', files, row, base: base ? baseName || base.slice(0, 8) : '',
        message: commit.message, token })
    }
    async function load(opts = {}) {
      try {
        graphId = undefined
        const token = ++request
        selection++
        comparison = undefined
        let results = repo.state.HEAD?.commit ? await source.history(limit + 1, file, all) : []
        if (token !== request) return
        if (all && opts.hash && !results.slice(0, limit).some(r => r.hash === opts.hash)) {
          all = false
          results = await source.history(limit + 1)
          if (token !== request) return
        }
        rows = results.slice(0, limit)
        const row = rows.find(r => r.hash === opts.hash) || rows[0]
        if (opts.base && row?.hash !== opts.hash) throw Error('History changed. Retry comparison.')
        graphId = crypto.randomUUID()
        web.postMessage({ type: 'rows', graphId, rows, repo: name(repo), file, all, reset: opts.reset,
          more: results.length > limit, hash: row?.hash, pinned: opts.baseName ? undefined : opts.base, branch: repo.state.HEAD?.name })
        if (row) await inspect(row.hash, opts.base, opts.baseName)
      } catch (e) { failed(e) }
    }
    view.onDidDispose(() => { disposed = true; request++; selection++ })
    web.onDidReceiveMessage(async m => {
      try {
        if (m.type === 'ready') {
          ready = true
          head = undefined
          return file ? load() : sync()
        }
        if (!repo) return
        if (m.type === 'more' || m.type === 'refresh') {
          if (m.type === 'more') limit += 150
          return load({ hash: m.hash, base: rows.some(r => r.hash === m.base) ? m.base : undefined })
        }
        if (m.type === 'scope') { all = !file && !!m.all; limit = 150; return load() }
        if (m.type === 'inspect') return await inspect(m.hash, m.base)
        if (m.type === 'copy' && rows.some(r => r.hash === m.hash)) await vscode.env.clipboard.writeText(m.hash)
        if (m.type === 'compare') await branch(repo, 'compare')
        if (m.type === 'diff' && comparison && m.token === selection) {
          const { files, parent, hash } = comparison
          const entry = files[m.index]
          if (entry && Number.isInteger(m.index)) {
            await diff(repo, entry, parent, hash, (parent?.slice(0, 8) || '∅') + ' → ' + hash.slice(0, 8))
          }
        }
      } catch (e) { failed(e) }
    })
    function rebaseOn(context, withAI) {
      const target = repo
      const valid = () => !disposed && !file && target && id(current()) === id(target) &&
        graphId && context?.graphId === graphId && rows.some(row => row.hash === context.hash) &&
        head === [target.state.HEAD?.name, target.state.HEAD?.commit].join(':')
      if (!valid()) throw Error('Graph changed. Right-click the commit again.')
      return exclusive('rebase', async () => {
        const agent = withAI && (availableAgents(vscode.extensions).find(a => a.id === selectedAgent()) || await chooseAgent(true))
        if (withAI && !agent) return
        await rebase(target, context.hash, {
          ui: vscode, source: git(target), valid, current: () => id(current()) === id(target),
          agent, ask: prompt => agent.id === 'copilot' ? copilotPrompt(prompt) : runAgent(agent, prompt)
        })
      })
    }
    render(web, 'graph')
    return { load, sync, rebaseOn }
  }

  const watched = new Map()
  function watch(repo) {
    const root = id(repo)
    if (!watched.has(root)) watched.set(root, repo.state.onDidChange(() => {
      if (selectedRoot === root) {
        clearTimeout(timer)
        timer = setTimeout(refresh, 180)
      }
      updateBlame()
    }))
  }

  const decoration = window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor('editorCodeLens.foreground'), margin: '0 0 0 3em', fontStyle: 'italic' }
  })
  keep(decoration)
  let enabled = context.globalState.get('blame', false), decorated, debounce, sequence = 0
  function updateBlame() {
    const token = ++sequence
    clearTimeout(debounce)
    decorated?.setDecorations(decoration, [])
    decorated = undefined
    const editor = window.activeTextEditor
    if (!enabled || !editor || editor.document.isDirty || editor.document.uri.scheme !== 'file') return
    const repo = api.getRepository(editor.document.uri)
    if (!repo?.state.HEAD?.commit) return
    const line = editor.selection.active.line
    debounce = setTimeout(async () => {
      try {
        const text = await git(repo).blame(path.relative(repo.rootUri.fsPath, editor.document.fileName), line + 1)
        if (token !== sequence || window.activeTextEditor !== editor) return
        decorated = editor
        editor.setDecorations(decoration, [{ range: editor.document.lineAt(line).range,
          renderOptions: { after: { contentText: text.slice(0, 125) } } }])
      } catch { /* Unsaved new files and ignored files have no Git history. */ }
    }, 280)
  }
  api.repositories.forEach(watch)
  keep(api.onDidOpenRepository(r => { watch(r); refresh(); updateBlame() }))
  keep(api.onDidCloseRepository(r => {
    const root = id(r)
    watched.get(root)?.dispose()
    watched.delete(root)
    refresh()
    updateBlame()
  }))
  keep({ dispose() { clearTimeout(timer); clearTimeout(debounce); watched.forEach(handler => handler.dispose()) } })
  keep(window.onDidChangeActiveTextEditor(updateBlame))
  keep(window.onDidChangeTextEditorSelection(updateBlame))
  keep(workspace.onDidSaveTextDocument(updateBlame))
  keep(workspace.onDidChangeTextDocument(e => {
    if (e.document === window.activeTextEditor?.document && e.contentChanges.length) updateBlame()
  }))
  updateBlame()

  for (const type of ['rebaseOn', 'rebaseOnWithAI']) {
    keep(commands.registerCommand('gitcrab.' + type, async context => {
      try {
        await graphView?.rebaseOn(context, type === 'rebaseOnWithAI')
      } catch (e) { report(e) }
    }))
  }

  for (const type of ['open', 'graph', 'branch', 'create', 'compare', 'history', 'blame', 'refresh']) {
    keep(commands.registerCommand('gitcrab.' + type, async uri => {
      try {
        if (type === 'open') return commands.executeCommand('gitcrab.changes.focus')
        if (type === 'blame') {
          enabled = !enabled
          updateBlame()
          window.setStatusBarMessage('GitCrab · Line blame ' + (enabled ? 'on' : 'off'), 3000)
          return context.globalState.update('blame', enabled)
        }
        const resource = uri instanceof Uri ? uri : active()
        if (type === 'history') {
          const repo = resource?.scheme === 'file' && api.getRepository(resource)
          if (!repo) throw Error('Open a file in a Git repository.')
          return fileHistory(repo, path.relative(repo.rootUri.fsPath, resource.fsPath).split(path.sep).join('/'))
        }
        const repo = current()
        if (!repo) throw Error('Open a Git repository first.')
        if (type === 'branch') {
          pendingBranches = id(repo)
          await commands.executeCommand('gitcrab.changes.focus')
          return refresh()
        }
        await action(repo, { type })
      } catch (e) { await report(e, type) }
    }))
  }
}
module.exports = { activate, configureAuthor, discardChange }
