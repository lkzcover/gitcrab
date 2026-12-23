const { workingSet } = require('./git')

async function pullAll(repo, source, { active, unsaved, progress }) {
  const branches = await source.branches()
  const remotes = new Map()
  const results = []
  const check = () => {
    if (!active()) throw Error('Repository changed. Pull All stopped.')
  }

  async function fetchTips(remote) {
    check()
    await repo.fetch(remote)
    // A deleted upstream may still have a stale local tracking ref.
    const refs = await repo.getRemoteRefs(remote, { heads: true })
    return new Map(refs.map(r => ['refs/heads/' + r.name, r.commit]))
  }

  async function update(branch) {
    const { ref, commit, remote, upstream, current } = branch
    if (branch.symbolic || !upstream.startsWith('refs/heads/')) return 'No upstream branch'
    if (!current && branch.checkedOut) return 'In another worktree'
    if (!remote || remote.startsWith('-') || !repo.state.remotes.some(r => r.name === remote))
      return 'No configured remote'

    if (!remotes.has(remote)) remotes.set(remote, fetchTips(remote))
    const tip = (await remotes.get(remote)).get(upstream)
    if (!tip) return 'Upstream missing'
    if (tip === commit) return 'Up to date'
    if (!await source.isAncestor(commit, tip))
      return await source.isAncestor(tip, commit) ? 'Ahead' : 'Diverged'

    const [live] = await source.branches(ref)
    if (live?.ref !== ref || live.symbolic || live.commit !== commit || live.current !== current ||
      live.remote !== remote || live.upstream !== upstream) return 'Branch changed'
    if (current) {
      if (!repo.resetKeep) return 'Update VS Code to fast-forward the current branch'
      const reason = await source.headSkipReason(branch, tip)
      if (reason) return reason
      if (workingSet(repo).length || unsaved() || repo.state.rebaseCommit) return 'Local changes or operation in progress'
      const head = repo.state.HEAD
      if (head?.name !== branch.name || head.commit !== commit) return 'Branch changed'
      check()
      // Use the verified commit even when pull.rebase or merge.ff would change pull behavior.
      await repo.resetKeep(tip)
    } else {
      if (live.checkedOut) return 'In another worktree'
      check()
      // A local, non-forced fetch rejects non-fast-forwards and checked-out branches.
      await repo.fetch('.', tip + ':' + ref)
    }
    return 'Updated'
  }

  for (const branch of branches) {
    check()
    progress(branch.name)
    try {
      results.push({ name: branch.name, status: await update(branch) })
    } catch (error) {
      results.push({ name: branch.name, status: 'Failed', detail: error.stderr?.trim() || error.message })
    }
  }
  return results
}

module.exports = pullAll
