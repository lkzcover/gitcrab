'use strict'

function branchPanel() {
  const panel = $('#branches'), list = $('#branchRows'), filter = $('#branchFilter')
  const apply = $('#branchApply'), mode = $('#branchMode')
  const groups = [['local', 'Local'], ['remote', 'Remote only'], ['gone', 'Upstream gone']]
  const collapsed = new Set()
  let rows = [], visible = [], selected, tree = true, error

  function close() {
    if (panel.hidden) return
    panel.hidden = true
    $('main').classList.remove('browsing')
    filter.value = ''
    collapsed.clear()
    rows = []
    visible = []
    selected = undefined
    list.replaceChildren()
    $('#branchDetails').hidden = true
    $('#branch').focus()
  }

  function update(open = state.showBranches) {
    if (panel.hidden && !open) return
    if (panel.hidden) {
      togglePullMenu(false)
      $('main').classList.add('browsing')
      panel.hidden = false
      list.replaceChildren(el('span', 'empty', 'Loading branches…'))
    }
    $('#branchCurrent').textContent = $('#branchCurrent').title = state.branch
    if (open) filter.focus()
    if (!state.busy) post('branches')
  }

  function receive(message) {
    if (panel.hidden || message.root !== state.root) return
    if (message.type === 'branchSwitched') return close()
    if (message.version !== state.version) return
    rows = message.rows || []
    error = message.error
    render()
  }

  function send(type, branch) {
    if (!branch || state.busy) return
    post(type, { ref: branch.ref, commit: branch.commit })
  }

  function description(b) {
    if (b.worktree) return (b.worktree.prunable ? 'Missing worktree' : 'In another worktree') +
      (b.worktree.path ? ' · ' + b.worktree.path : '')
    if (b.group === 'remote') return 'Remote only'
    const target = b.tracking.replace(/^refs\/(heads|remotes)\//, '')
    const labels = []
    if (target) {
      const upstream = target === b.remote + '/' + b.name ? b.remote : target
      if (b.track === 'gone') labels.push('Upstream gone · ' + upstream)
      else if (!b.ahead && !b.behind) labels.push('Synced with ' + upstream)
      else {
        if (b.ahead) labels.push(b.ahead + ' ahead of ' + upstream)
        if (b.behind) labels.push(b.behind + ' behind ' + upstream)
      }
    }
    if (b.unlinked.length) labels.push('Unlinked · ' + b.unlinked.join(', '))
    return labels.join(' · ') || 'Local only'
  }

  function select(b) {
    selected = b
    list.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false')
    $('#branchDetails').hidden = !b
    if (!b) return
    visible.find(item => item.branch === b).node.setAttribute('aria-pressed', 'true')
    $('#branchName').textContent = $('#branchName').title = b.name
    $('#branchSubject').textContent = $('#branchSubject').title = b.subject
    $('#branchHash').textContent = b.commit.slice(0, 7)
    $('#branchHash').title = b.commit
    $('#branchAge').textContent = '· ' + ago(b.date)
    $('#branchAge').title = new Date(b.date).toLocaleString()
    $('#branchSync').textContent = $('#branchSync').title = description(b)
    $('#branchSync').className = b.group === 'gone' ? 'gone' : b.ahead ? 'ahead' : b.behind ? 'behind' : ''
    apply.textContent = b.current ? 'Current branch' : b.worktree ? 'View worktree' :
      b.group === 'remote' ? 'Create & switch' : 'Switch branch'
    apply.disabled = !!b.current
  }

  function entry(box, b, name) {
    const row = el('div', 'line branch-row')
    const node = el('button', 'flex branch-pick')
    node.title = b.name + '\n' + description(b)
    node.setAttribute('aria-label', b.name)
    node.setAttribute('aria-pressed', 'false')
    if (b.current) node.setAttribute('aria-current', 'true')
    node.append(icon(b.current ? 'check' : 'branch'), el('span', 'flex', name))
    if (b.ahead) node.append(el('span', 'ahead', '↑' + b.ahead))
    if (b.behind) node.append(el('span', 'behind', '↓' + b.behind))
    const kind = b.worktree ? 'open' : b.group === 'remote' ? 'cloud' : b.group === 'gone' ? 'gone' :
      b.tracking ? 'link' : b.unlinked.length ? 'unlinked' : 'local'
    const tag = el('small', 'line ' + kind)
    const label = b.worktree ? 'Worktree' : b.remote || b.unlinked.join(', ') || 'Local only'
    tag.append(icon(kind), el('span', '', label))
    node.append(tag)
    node.onclick = () => select(b)
    visible.push({ branch: b, node })
    row.append(node)
    if (b.deletable) row.append(button('Delete local branch ' + b.name, 'trash', () => send('deleteBranch', b)))
    box.append(row)
  }

  function section(box, key, label, symbol, count, draw) {
    const open = !collapsed.has(key)
    const title = el('button', count ? 'heading branch-group ' + symbol : 'folder')
    title.append(icon('down'), icon(symbol), el('span', '', label))
    if (count) title.append(el('span', 'badge', count))
    title.dataset.key = key
    title.setAttribute('aria-expanded', String(open))
    title.onclick = () => {
      if (open) collapsed.add(key)
      else collapsed.delete(key)
      render()
      Array.from(list.querySelectorAll('[data-key]')).find(n => n.dataset.key === key)?.focus({ preventScroll: true })
    }
    box.append(title)
    if (open) {
      const children = el('div', count ? 'branch-group-body' : 'children')
      box.append(children)
      draw(children)
    }
  }

  function draw(box, items, prefix = '') {
    const folders = new Map()
    for (const b of items) {
      const name = (b.localName || b.name).slice(prefix.length)
      const slash = name.indexOf('/')
      if (!tree || filter.value.trim() || slash < 0 || b.current) {
        entry(box, b, name)
        continue
      }
      const dir = name.slice(0, slash)
      if (!folders.has(dir)) folders.set(dir, [])
      folders.get(dir).push(b)
    }
    for (const [dir, children] of folders) {
      const first = children[0], path = prefix + dir + '/'
      if (children.length === 1) entry(box, first, (first.localName || first.name).slice(prefix.length))
      else section(box, first.group + '/' + path, dir, 'folder', 0, sub => draw(sub, children, path))
    }
  }

  function render() {
    const scroll = list.scrollTop
    const query = filter.value.trim().toLowerCase()
    list.replaceChildren()
    visible = []
    for (const [group, label] of groups) {
      const items = rows.filter(b => b.group === group &&
        [b.name, b.tracking, ...(b.unlinked || [])].some(value => value?.toLowerCase().includes(query)))
      if (!items.length) continue
      items.sort((a, b) => Number(b.current) - Number(a.current))
      section(list, (query ? 'search:' : '') + group, label, group === 'remote' ? 'cloud' : group,
        items.length, box => draw(box, items))
    }
    if (!list.childElementCount)
      list.append(el('span', 'empty', error || (query ? 'No matching branches' : 'No branches yet')))
    select(visible.find(item => item.branch.ref === selected?.ref)?.branch || visible[0]?.branch)
    list.scrollTop = scroll
  }

  $('#branch').onclick = () => update(true)
  $('#branchBack').onclick = close
  apply.onclick = () => send('switchBranch', selected)
  mode.onclick = () => {
    tree = !tree
    mode.replaceChildren(icon(tree ? 'list' : 'tree'))
    mode.title = tree ? 'Show as list' : 'Group by folder'
    mode.setAttribute('aria-label', mode.title)
    render()
  }
  filter.oninput = () => {
    selected = undefined
    list.scrollTop = 0
    for (const [key] of groups) collapsed.delete('search:' + key)
    render()
  }
  panel.onkeydown = e => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (!filter.value) return close()
      filter.value = ''
      filter.oninput()
      filter.focus()
    }
    if (e.key === 'Enter' && e.target === filter && selected) apply.click()
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && visible.length) {
      e.preventDefault()
      const index = visible.findIndex(item => item.branch === selected)
      const next = visible[(index + (e.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length]
      select(next.branch)
      if (e.target !== filter) next.node.focus({ preventScroll: true })
      next.node.scrollIntoView({ block: 'nearest' })
    }
  }
  return { update, receive, close }
}
