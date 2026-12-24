'use strict'
let state = {}, drafts = vscode.getState()?.drafts || {}
const input = $('#message')
const generate = $('#generate')
const pullOptions = $('#pullOptions')
const pullMenu = $('#pullMenu')
const pullAll = $('[data-action=pullAll]')
function togglePullMenu(open) {
  pullMenu.hidden = !open
  pullOptions.setAttribute('aria-expanded', String(open))
  if (open) pullAll.focus()
}
pullOptions.onclick = () => togglePullMenu(pullMenu.hidden)
document.addEventListener('keydown', e => {
  if (!pullMenu.hidden && e.key === 'Escape') {
    togglePullMenu(false)
    pullOptions.focus()
  }
})
function dismissPullMenu(e) {
  if (!pullMenu.hidden && !pullOptions.contains(e.target) && !pullMenu.contains(e.target)) togglePullMenu(false)
}
document.addEventListener('pointerdown', dismissPullMenu)
document.addEventListener('focusin', dismissPullMenu)
window.addEventListener('blur', () => togglePullMenu(false))
const post = (type, extra) => vscode.postMessage({ type, root: state.root, version: state.version, ...extra })
const branches = branchPanel()
const shortcut = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'
$('kbd').textContent = shortcut + ' ↵'
function buttons() {
  const count = state.files?.filter(f => f.group === 'staged').length
  for (const node of document.querySelectorAll('button:not(#branches button), select')) node.disabled = !!state.busy
  $('#branches').inert = !!state.busy
  const conflicts = state.files?.some(f => f.group === 'conflicts')
  $('#commit').disabled = state.busy || !count || !input.value.trim() || conflicts
  generate.disabled = state.busy || !state.files?.length || conflicts
  const generating = !!state.generating
  const provider = state.agent ? ' with ' + state.agent : ''
  generate.title = generating ? 'Generating commit message' + provider + '…' : 'Generate Commit Message' + provider
  generate.setAttribute('aria-label', generate.title)
  $('#agent').title = 'Choose Commit Message Agent' + (state.agent ? ' · ' + state.agent : '')
  $('#agent').setAttribute('aria-label', $('#agent').title)
  if (generating !== (generate.getAttribute('aria-busy') === 'true')) {
    generate.setAttribute('aria-busy', String(generating))
    generate.replaceChildren(icon(generating ? 'refresh' : 'sparkle'))
  }
  $('#commitLabel').textContent = count ? 'Commit staged (' + count + ')' : 'Commit staged'
  for (const node of document.querySelectorAll('.tools button')) {
    node.disabled ||= !state.remote || (node.dataset.action === 'pull' && !state.upstream)
    node.title = !state.remote ? 'No remote' : node.dataset.action === 'push' && !state.upstream ?
      'Publish branch' : node.dataset.action === 'pull' && !state.upstream ? 'No upstream' :
      node === pullOptions ? 'Pull options' : node === pullAll ? 'Fast-forward all tracking branches' : ''
  }
  if (pullOptions.disabled) togglePullMenu(false)
}
function save() {
  drafts[state.root] = input.value
  vscode.setState({ drafts })
  buttons()
}
input.oninput = save
input.onkeydown = e => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault()
    $('#commit').click()
  }
}
$('#repos').onchange = e => post('select', { root: e.target.value })
document.querySelectorAll('[data-action]').forEach(node => {
  node.onclick = () => {
    if (node === pullAll) togglePullMenu(false)
    post(node.dataset.action, node.id === 'commit' || node === generate ? { text: input.value } : {})
  }
})
const folded = new Set()
function disclosure(title, content, group, path, render) {
  const key = JSON.stringify([state.root, group, path])
  title.prepend(icon('down'))
  function update() {
    content.hidden = folded.has(key)
    title.setAttribute('aria-expanded', !content.hidden)
    if (!content.hidden && !content.hasChildNodes()) render()
  }
  title.onclick = () => {
    if (content.hidden) folded.delete(key)
    else folded.add(key)
    update()
  }
  update()
}
function fileTree(items) {
  const directory = () => ({ folders: new Map(), files: [] })
  const root = directory()
  for (const item of items) {
    let node = root
    for (const part of item.file.split('/').slice(0, -1)) {
      if (!node.folders.has(part)) node.folders.set(part, directory())
      node = node.folders.get(part)
    }
    node.files.push(item)
  }
  return root
}
function drawTree(box, tree, group, drawFile, prefix = '') {
  for (let [name, node] of tree.folders) {
    while (!node.files.length && node.folders.size === 1) {
      const [part, child] = node.folders.entries().next().value
      name += '/' + part
      node = child
    }
    const path = prefix + name
    const title = el('button', 'folder')
    title.title = path
    title.append(icon('folder'), el('span', '', name))
    const children = el('div', 'children')
    disclosure(title, children, group, path, () => drawTree(children, node, group, drawFile, path + '/'))
    box.append(title, children)
  }
  for (const item of tree.files) box.append(drawFile(item))
}
function drawFiles() {
  const box = $('#files')
  box.replaceChildren()
  if (!state.files.length) {
    const clean = el('div', 'clean line', 'Working tree clean')
    clean.prepend(icon('check'))
    box.append(clean)
  }
  for (const [group, label] of [['conflicts', 'Conflicts'], ['staged', 'Staged'], ['changes', 'Changes']]) {
    const list = state.files.filter(f => f.group === group)
    if (!list.length) continue
    const undo = group === 'staged'
    const verb = undo ? 'Unstage' : 'Stage'
    const toggle = file => post(undo ? 'unstage' : 'stage', { group, file })
    const head = el('div', 'line heading')
    const title = el('button', 'flex', label)
    title.append(el('span', 'badge', list.length))
    const content = el('div')
    head.append(title)
    if (group !== 'conflicts') head.append(button(verb + ' all', undo ? 'minus' : 'plus', () => toggle()))
    box.append(head, content)
    function drawFile(item) {
      const row = el('div', 'line change')
      const send = type => post(type, { group, file: item.file })
      row.append(fileButton(item, () => send('diff'), group === 'conflicts'))
      if (item.status !== 'D') row.append(button('Open file', 'open', () => send('open')))
      if (group === 'changes') {
        const untracked = item.status === '?'
        const title = (untracked ? 'Move to Trash: ' : item.status === 'D' ? 'Restore file: ' : 'Discard changes: ') + item.file
        const revert = button(title, untracked ? 'trash' : 'revert', () => send('discard'))
        revert.className = 'discard'
        row.append(revert)
      }
      row.append(button(verb + ' ' + item.file, undo ? 'minus' : 'plus', () => toggle(item.file)))
      return row
    }
    disclosure(title, content, group, '', () => {
      if (group === 'conflicts') {
        for (const item of list) content.append(drawFile(item))
      } else drawTree(content, fileTree(list), group, drawFile)
    })
  }
}
window.addEventListener('message', ({ data: m }) => {
  if (m.type === 'branches' || m.type === 'branchSwitched') return branches.receive(m)
  if (m.type === 'pushCount') {
    if (m.version === state.version) $('#ahead').textContent = m.ahead || ''
    return
  }
  if (m.type === 'busy') {
    state.busy = true
    state.generating = m.generating
  }
  if (m.type === 'generated' && m.root === state.root && m.previous === input.value) {
    input.value = m.text
    save()
    input.focus()
    input.setSelectionRange(0, 0)
  }
  if (m.type === 'committed' && m.text === drafts[m.root]) {
    delete drafts[m.root]
    if (m.root === state.root) input.value = ''
    vscode.setState({ drafts })
  }
  if (m.type === 'state') {
    if (state.root !== m.root) {
      togglePullMenu(false)
      branches.close()
    }
    $('main').hidden = !m.root
    $('#empty').hidden = !!m.root
    if (!m.root) { state = m; $('#empty').textContent = 'Open a folder with a Git repository.'; return }
    if (state.root !== m.root) {
      input.value = drafts[m.root] || ''
      $('#recent').replaceChildren()
    }
    if (!m.checkingPush || state.root !== m.root || state.branch !== m.branch) {
      $('#ahead').textContent = m.ahead || ''
    }
    state = m
    $('#repos').replaceChildren(...m.repos.map(r => {
      const option = new Option(r.name, r.root, false, r.root === m.root)
      option.title = r.path
      return option
    }))
    $('#repos').title = $('#repos').selectedOptions[0].title
    $('#branch strong').textContent = m.branch
    $('#branch').title = 'Switch branch · ' + m.branch
    $('#behind').textContent = m.behind || ''
    drawFiles()
    branches.update()
  }
  if (m.type === 'recent') {
    $('#recent').replaceChildren()
    if (!m.rows?.length) $('#recent').append(el('small', 'empty', m.error || 'No commits yet'))
    for (const row of m.rows || []) {
      const node = el('button', 'recent')
      node.title = row.subject + '\n' + row.author + ' · ' + new Date(row.date).toLocaleString()
      node.append(el('i'), el('span', 'flex', row.subject), el('small', '', ago(row.date)))
      node.onclick = () => post('graph', { hash: row.hash })
      $('#recent').append(node)
    }
  }
  buttons()
})
post('ready')
