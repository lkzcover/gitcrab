async function branchItems(repo, source) {
  const [refs, trees] = await Promise.all([source.branchList(), source.worktrees()])
  const remotes = repo.state.remotes.map(r => r.name).sort((a, b) => b.length - a.length)
  const locals = new Map(), tracked = new Set(), remote = []
  for (const b of refs) {
    if (b.symbolic || b.name.startsWith('-')) continue
    if (b.ref.startsWith('refs/remotes/')) {
      remote.push(b)
      continue
    }
    const tree = !b.current && trees.get(b.name)
    const group = b.tracking.startsWith('refs/remotes/') && b.track === 'gone' ? 'gone' : 'local'
    const worktree = tree || (!b.current && b.checkedOut ? {} : undefined)
    locals.set(b.name, {
      ...b, group, worktree, unlinked: [], deletable: !b.current && !worktree,
      ahead: Number(b.track.match(/ahead (\d+)/)?.[1] || 0),
      behind: Number(b.track.match(/behind (\d+)/)?.[1] || 0)
    })
    tracked.add(b.tracking)
  }

  const remoteOnly = []
  for (const b of remote) {
    const prefix = remotes.find(r => b.name.startsWith(r + '/')) || b.name.split('/')[0]
    const localName = b.name.slice(prefix.length + 1)
    if (!localName || localName === 'HEAD') continue
    const local = locals.get(localName)
    if (local) {
      if (local.tracking !== b.ref) local.unlinked.push(prefix)
    } else if (!tracked.has(b.ref)) {
      remoteOnly.push({ ...b, localName, remote: prefix, group: 'remote' })
    }
  }
  return [...locals.values(), ...remoteOnly]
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

module.exports = { branchItems, deleteLocal }
