const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const fs = require('node:fs/promises')
const path = require('node:path')
const execute = promisify(execFile)

function reader(binary, root) {
  async function run(args, env) {
    const result = await execute(binary, ['--no-pager', '--literal-pathspecs', ...args], {
      cwd: root, timeout: 20000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
    })
    return result.stdout
  }

  const git = (...args) => run(args)

  async function checkRebase() {
    const [prefix, dir] = (await git('rev-parse', '--show-prefix', '--absolute-git-dir')).split(/\r?\n/)
    if (prefix || !dir) throw Error('Repository root changed. Reopen the repository before rebasing.')
    const entries = await fs.readdir(dir)
    if (['rebase-apply', 'rebase-merge', 'sequencer', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START']
      .some(entry => entries.includes(entry))) throw Error('Finish the current Git operation before rebasing.')
  }

  async function worktrees() {
    const branches = new Map()
    let output
    try {
      output = await git('worktree', 'list', '--porcelain', '-z')
    } catch (error) {
      // Older Git versions lack -z. Checkout still enforces worktree ownership.
      if (error.code === 129) return branches
      throw error
    }
    for (const record of output.split('\0\0')) {
      const fields = record.split('\0')
      const branch = fields.find(field => field.startsWith('branch refs/heads/'))
      if (!branch || !fields[0].startsWith('worktree ')) continue
      branches.set(branch.slice('branch refs/heads/'.length), {
        path: fields[0].slice('worktree '.length),
        prunable: fields.some(field => field === 'prunable' || field.startsWith('prunable '))
      })
    }
    return branches
  }

  async function readBranches(refs, details) {
    const format = '%(refname)%00%(objectname)%00%(HEAD)%00%(upstream:remotename)%00' +
      '%(upstream:remoteref)%00%(if)%(worktreepath)%(then)1%(end)%00%(symref)' +
      (details ? '%00%(upstream)%00%(upstream:track,nobracket)%00%(committerdate:unix)%00%(subject)' : '')
    // The upstream tracking status contains localized words such as "ahead" and "gone".
    const output = await run(['for-each-ref', '--format=' + format, ...refs], { LC_ALL: 'C' })
    return output.split('\n').filter(Boolean).map(line => {
      const [ref, commit, head, remote, upstream, checkedOut, symbolic, tracking, track, time, subject] = line.split('\0')
      const branch = { ref, name: ref.replace(/^refs\/(heads|remotes)\//, ''), commit, current: head === '*',
        remote, upstream, checkedOut: !!checkedOut, symbolic: !!symbolic }
      if (details) Object.assign(branch, { tracking, track, date: Number(time) * 1000, subject })
      return branch
    })
  }

  const branches = (ref = 'refs/heads/') => readBranches([ref], false)
  const branchList = () => readBranches(['refs/heads/', 'refs/remotes/'], true)

  async function isAncestor(base, tip) {
    try {
      await git('merge-base', '--is-ancestor', base, tip)
      return true
    } catch (error) {
      if (error.code === 1) return false
      throw error
    }
  }

  async function headSkipReason(branch, tip) {
    const gitDir = (await git('rev-parse', '--absolute-git-dir')).trimEnd()
    const markers = await fs.readdir(gitDir)
    if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START', 'rebase-merge', 'rebase-apply', 'sequencer']
      .some(file => markers.includes(file))) return 'Git operation in progress'

    // Git may overwrite ignored files during a fast-forward. Check incoming paths,
    // including new names from renames and ignored symlinks in parent directories.
    const added = await git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--diff-filter=A', '--name-only', '-z',
      branch.commit, tip, '--')
    const checked = new Set()
    for (const file of added.split('\0').filter(Boolean)) {
      let entry = root
      for (const part of file.split('/')) {
        entry = path.join(entry, part)
        if (checked.has(entry)) continue
        try {
          const stat = await fs.lstat(entry)
          if (!stat.isDirectory() || entry === path.join(root, file)) return 'Local file would be overwritten'
          checked.add(entry)
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          break
        }
      }
    }
    const status = await git('status', '--porcelain=v2', '--branch', '--untracked-files=normal',
      '--ignore-submodules=none', '--')
    const lines = status.trimEnd().split('\n')
    if (!lines.includes('# branch.oid ' + branch.commit) || !lines.includes('# branch.head ' + branch.name))
      return 'Branch changed'
    if (lines.some(line => !line.startsWith('# '))) return 'Local changes'
  }

  async function pushCount(head, remote) {
    if (head.upstream) return Number(await git('rev-list', '--count', '@{upstream}..HEAD', '--'))

    // First push targets the same branch name, which may already exist on the remote.
    const target = 'refs/remotes/' + remote + '/' + head.name
    try {
      await git('show-ref', '--verify', '--quiet', '--', target)
    } catch (error) {
      if (error.code !== 1) throw error
      return Number(await git('rev-list', '--count', 'HEAD', '--not', '--remotes=' + remote, '--'))
    }
    return Number(await git('rev-list', '--count', target + '..HEAD', '--'))
  }

  async function commitDiff(files) {
    const staged = files.some(f => f.group === 'staged')
    const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv']
    if (staged) args.push('--cached')
    let diff = await git(...args, '--')
    if (!staged) {
      for (const file of files) {
        if (file.status === '?') diff += 'Untracked file: ' + JSON.stringify(file.file) + '\n'
      }
    }
    if (!diff) throw Error('No changes to summarize. Refresh and try again.')
    return diff
  }

  async function history(limit, file, all = false) {
    const args = ['log', '--no-show-signature', '--topo-order', '-z', '-n', String(limit),
      '--format=%H%x00%P%x00%an%x00%ct%x00%D%x00%s']
    if (file) args.push('--follow', '--', file)
    else if (all) args.push('--branches', '--remotes', '--tags', 'HEAD', '--')
    else args.push('--')
    const fields = (await git(...args)).split('\0')
    const rows = []
    for (let i = 0; i + 5 < fields.length; i += 6) {
      const [hash, parents, author, time, refs, subject] = fields.slice(i, i + 6)
      rows.push({ hash, parents: parents ? parents.split(' ') : [], author,
        date: Number(time) * 1000, refs, subject })
    }
    return rows
  }

  async function changes(base, tip) {
    const args = base ? ['diff', base, tip] : ['diff-tree', '--root', '--no-commit-id', '-r', tip]
    const parts = (await git(...args, '--no-ext-diff', '--name-status', '-z', '-M', '--')).split('\0')
    const files = []
    for (let i = 0; i < parts.length - 1;) {
      const status = parts[i++][0]
      const old = parts[i++]
      const file = status === 'R' || status === 'C' ? parts[i++] : old
      files.push({ status, file, old })
    }
    return files
  }

  async function blame(file, line) {
    const output = await git('blame', '--line-porcelain', '-L', line + ',' + line, '--', file)
    if (/^0+ /.test(output)) return 'Uncommitted changes'
    const value = key => output.match(new RegExp('^' + key + ' (.*)$', 'm'))?.[1]
    return [value('author'), new Date(Number(value('author-time')) * 1000).toLocaleDateString(),
      value('summary')].join('  ·  ')
  }
  return { checkRebase, worktrees, branches, branchList, isAncestor, headSkipReason, pushCount, commitDiff, history, changes, blame }
}

function workingSet(repo) {
  const { indexChanges, workingTreeChanges, untrackedChanges, mergeChanges } = repo.state
  const relative = uri => path.relative(repo.rootUri.fsPath, uri.fsPath).split(path.sep).join('/')
  const files = []
  for (const [group, list] of Object.entries({
    conflicts: mergeChanges, staged: indexChanges, changes: [...workingTreeChanges, ...untrackedChanges]
  })) {
    for (const entry of list) {
      const status = group === 'conflicts' ? 'U' : ['M','A','D','R','C','M','D','?','I','A','R','T'][entry.status] || 'M'
      files.push({ group, file: relative(entry.uri), old: relative(entry.originalUri), status })
    }
  }
  return files
}

module.exports = { reader, workingSet }
