const path = require('node:path')

// QuickPick interprets icon markup in labels, descriptions and details.
const literal = text => text.replaceAll('$(', '\\$(')

async function branchItems(repo, source, ui) {
  const [refs, trees] = await Promise.all([source.branchList(), source.worktrees()])
  const local = [], remoteOnly = [], gone = []
  const remotes = repo.state.remotes.map(r => r.name).sort((a, b) => b.length - a.length)
  const matching = new Map()
  const locals = new Set(), tracked = new Set()
  const trash = { iconPath: new ui.ThemeIcon('trash'), tooltip: 'Delete local branch' }
  const branches = refs.filter(b => !b.symbolic && !b.name.startsWith('-'))
  for (const b of branches) {
    if (b.ref.startsWith('refs/heads/')) {
      locals.add(b.name)
      tracked.add(b.tracking)
      continue
    }
    const remote = remotes.find(r => b.name.startsWith(r + '/')) || b.name.split('/')[0]
    b.localName = b.name.slice(remote.length + 1)
    if (!matching.has(b.localName)) matching.set(b.localName, [])
    matching.get(b.localName).push(b.name)
  }

  for (const b of branches) {
    const item = { label: literal(b.name), branch: b, detail: literal(b.subject + ' · ' + b.age) }
    if (b.ref.startsWith('refs/remotes/')) {
      if (b.localName && b.localName !== 'HEAD' && !locals.has(b.localName) && !tracked.has(b.ref))
        remoteOnly.push({ ...item, iconPath: new ui.ThemeIcon('cloud'), description: 'Create & switch' })
      continue
    }

    const missing = b.tracking.startsWith('refs/remotes/') && b.track === 'gone'
    const group = missing ? gone : local
    const tree = !b.current && trees.get(b.name)
    const status = []
    if (b.current) status.push('Current')
    else if (tree || b.checkedOut) {
      status.push(tree?.prunable ? 'Missing worktree' : 'In another worktree')
      if (tree) item.detail = literal(tree.path)
    } else item.buttons = [trash]

    const same = matching.get(b.name) || []
    if (b.tracking) {
      const target = b.tracking.replace(/^refs\/(heads|remotes)\//, '')
      status.push(target === b.remote + '/' + b.name ? b.remote : target)
      status.push(b.track === 'gone' ? 'Upstream gone' :
        b.track.replace('ahead ', '↑').replace('behind ', '↓').replace(', ', ' ') || 'Synced')
    }
    const other = same.filter(name => 'refs/remotes/' + name !== b.tracking)
    if (other.length) status.push(other.join(', ') + ' · Unlinked')
    else if (!b.tracking) status.push('Local only')
    item.description = literal(status.join(' · '))
    item.iconPath = new ui.ThemeIcon(b.current ? 'check' : missing ? 'cloud-offline' : 'git-branch')
    if (b.current) group.unshift(item)
    else group.push(item)
  }

  return [['Local', local], ['Remote only', remoteOnly], ['Upstream gone', gone]].flatMap(([name, items]) =>
    items.length ? [{ kind: ui.QuickPickItemKind.Separator, label: name + ' (' + items.length + ')' }, ...items] : [])
}

async function deleteLocal(repo, source, branch, check, window) {
  const { name, ref, commit } = branch
  async function verify() {
    check()
    const [live] = await source.branches(ref)
    if (ref !== 'refs/heads/' + name || name.startsWith('-') || live?.ref !== ref || live.symbolic ||
      live.current || live.checkedOut || live.commit !== commit || live.remote !== branch.remote ||
      live.upstream !== branch.upstream) throw Error('Branch changed or in use. Review the branch list and try again.')
    check()
  }
  const detail = repo.rootUri.fsPath + '\n\nOnly the local branch will be deleted. Remote branches will be kept.'
  const remove = 'Delete Local Branch'
  await verify()
  if (await window.showWarningMessage('Delete local branch “' + name + '”?', { modal: true, detail }, remove) !== remove)
    return

  // Git checks the upstream instead of HEAD when one exists. Protect both cases.
  let target = 'HEAD'
  let risk = 'You could lose access to unmerged commits, including ' + commit.slice(0, 12) + '.'
  if (await source.isAncestor(commit, 'HEAD')) {
    await verify()
    try {
      await repo.deleteBranch(name, false)
      return
    } catch (error) {
      if (error.gitErrorCode !== 'BranchNotFullyMerged') throw error
      target = 'its upstream'
      risk = 'HEAD contains ' + commit.slice(0, 12) + ', but the upstream branch does not.'
    }
  }
  const force = 'Force Delete Local Branch'
  const warning = '“' + name + '” is not fully merged into ' + target + '. Delete anyway?'
  if (await window.showWarningMessage(warning, {
    modal: true, detail: repo.rootUri.fsPath + '\n\n' + risk
  }, force) !== force) return
  await verify()
  await repo.deleteBranch(name, true)
}

async function pickBranch(repo, source, check, ui) {
  const items = await branchItems(repo, source, ui)
  check()
  const picker = ui.window.createQuickPick()
  picker.placeholder = 'Switch branch in ' + path.basename(repo.rootUri.fsPath)
  picker.matchOnDescription = true
  picker.keepScrollPosition = true
  picker.items = items
  try {
    return await new Promise((resolve, reject) => {
      let deleting = false, hidden = false
      picker.onDidHide(() => {
        if (deleting) hidden = true
        else resolve()
      })
      picker.onDidAccept(() => {
        if (!deleting) resolve(picker.selectedItems[0]?.branch)
      })
      picker.onDidTriggerItemButton(async ({ item, button }) => {
        if (deleting || !item.buttons?.includes(button) || !picker.items.includes(item)) return
        deleting = true
        picker.enabled = false
        picker.ignoreFocusOut = true
        picker.busy = true
        try {
          await deleteLocal(repo, source, item.branch, check, ui.window)
          check()
          picker.items = await branchItems(repo, source, ui)
          check()
        } catch (error) {
          reject(error)
          return
        }
        picker.busy = false
        picker.ignoreFocusOut = false
        picker.enabled = true
        deleting = false
        if (hidden) picker.show()
        hidden = false
      })
      picker.show()
    })
  } finally {
    picker.dispose()
  }
}

module.exports = { pickBranch, deleteLocal }
