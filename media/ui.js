'use strict'
const vscode = acquireVsCodeApi()
const $ = selector => document.querySelector(selector)
function el(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text != null) node.textContent = text
  return node
}
const icons = {
  back:'M20 12H4m7-7-7 7 7 7', list:'M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5',
  tree:'M3 3h6v5H3zM6 8v11h6M6 12h6M12 9h8v5h-8zM12 17h8v5h-8z',
  local:'M3 4h18v12H3zM8 20h8m-4-4v4',
  cloud:'M7 18h11a4.5 4.5 0 0 0 .2-9A6.7 6.7 0 0 0 5.5 10 4.1 4.1 0 0 0 7 18Z',
  gone:'M3 3l18 18M5.6 9.6a4.4 4.4 0 0 0 1 8.5H15M9 5a7 7 0 0 1 9.2 4 4.5 4.5 0 0 1 2.5 8',
  link:'M9 15l6-6m-4-2 2-2a4.3 4.3 0 0 1 6 6l-2 2m-4 4-2 2a4.3 4.3 0 0 1-6-6l2-2',
  unlinked:'M11 7l2-2a4.3 4.3 0 0 1 6 6l-2 2m-4 4-2 2a4.3 4.3 0 0 1-6-6l2-2M4 4l3 3m10 10 3 3',
  sparkle:'M10 5c1 6 2 7 8 8-6 1-7 2-8 8-1-6-2-7-8-8 6-1 7-2 8-8ZM18 2v6m-3-3h6m-2 12v4m-2-2h4',
  repo: 'M5 19a3 3 0 0 1 3-3h11V3H8a3 3 0 0 0-3 3v13a2 2 0 0 0 2 2h12v-5M9 7h6M9 10h4',
  branch: 'M6 3v12m3 3a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M18 9c0 7-11 3-12 6',
  graph: 'M6 2v3.1 M6 10.5V22 M6 17c0-7 12-4 12-11V2 M18 6v7.4 M18 18.7V22 M6 5.1a2.7 2.7 0 1 0 0 5.4a2.7 2.7 0 1 0 0-5.4 M18 13.3a2.7 2.7 0 1 0 0 5.4a2.7 2.7 0 1 0 0-5.4',
  compare: 'M5 9v9h7m-3-3 3 3-3 3M19 15V6h-7m3-3-3 3 3 3M8 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M22 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  down:'m7 10 5 5 5-5', right:'m9 6 6 6-6 6', plus:'M5 12h14M12 5v14', minus:'M5 12h14',
  check:'m4 12 5 5L20 6', open:'M13 4h7v7M20 4 10 14M9 5H4v15h15v-5',
  revert:'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 0 12h-3',
  trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  refresh:'M20 9a8.5 8.5 0 1 0 0 6M20 4v5h-5', pull:'M12 3v15m-6-6 6 6 6-6M4 21h16',
  push:'M12 18V3m-6 6 6-6 6 6M4 21h16', search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  copy:'M9 9h11v12H9zM5 15H3V3h11v2', close:'m6 6 12 12M18 6 6 18',
  file:'M5 3h9l5 5v13H5zM14 3v6h5',
  folder:'M3 5h7l2 2h9v12H3z'
}
function svg(tag, attrs) {
  const item = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [k, v] of Object.entries(attrs)) item.setAttribute(k, v)
  return item
}
function icon(name) {
  const node = svg('svg', { viewBox:'0 0 24 24', width:16, height:16, fill:'none', stroke:'currentColor',
    'stroke-width':1.7, 'stroke-linecap':'round', 'stroke-linejoin':'round', 'aria-hidden':true })
  node.append(svg('path', { d: icons[name] }))
  return node
}
document.querySelectorAll('[data-icon]').forEach(button => {
  button.prepend(icon(button.dataset.icon))
  if (button.title) button.setAttribute('aria-label', button.title)
})
function button(title, symbol, click) {
  const node = el('button')
  node.title = title
  node.setAttribute('aria-label', title)
  node.append(icon(symbol))
  node.onclick = click
  return node
}
function fileButton(item, click, showPath = true) {
  const node = el('button', 'file flex')
  const parts = item.file.split('/')
  node.append(el('b', 'status s' + item.status, item.status), el('span', '', parts.pop()))
  if (showPath) node.append(el('small', '', parts.join('/')))
  node.title = (item.old !== item.file ? item.old + ' → ' : '') + item.file
  node.onclick = click
  return node
}
const folded = new Set()
function disclosure(title, content, scope, path, render) {
  const key = JSON.stringify([scope, path])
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
function drawFileTree(box, items, scope, drawFile) {
  const directory = () => ({ folders: new Map(), files: [] })
  const root = directory()
  for (const [index, item] of items.entries()) {
    let node = root
    for (const part of item.file.split('/').slice(0, -1)) {
      if (!node.folders.has(part)) node.folders.set(part, directory())
      node = node.folders.get(part)
    }
    node.files.push({ item, index })
  }
  drawTree(box, root, scope, drawFile)
}
function drawTree(box, tree, scope, drawFile, prefix = '') {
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
    disclosure(title, children, scope, path, () => drawTree(children, node, scope, drawFile, path + '/'))
    box.append(title, children)
  }
  for (const { item, index } of tree.files) box.append(drawFile(item, index))
}
function ago(ms) {
  const seconds = Math.floor((Date.now() - ms) / 1000)
  for (const [limit, unit] of [[31536000,'y'], [2592000,'mo'], [86400,'d'], [3600,'h'], [60,'m']]) {
    if (seconds >= limit) return Math.floor(seconds / limit) + unit
  }
  return 'now'
}
