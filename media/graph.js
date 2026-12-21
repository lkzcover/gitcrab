'use strict'
let rows = [], hash, pinned, file, selected, all, graphId
const send = (type, extra) => vscode.postMessage({ type, hash, base: pinned, ...extra })
const colors = ['#9c89fa','#21b79b','#ee9462','#5b9df6','#e572ac','#c1a044']
function draw() {
  const q = $('#search').value.trim().toLowerCase()
  const found = rows.filter(r => !q || [r.subject,r.author,r.hash,r.refs].join(' ').toLowerCase().includes(q))
  const linear = file || q
  const { lines, width } = layout(linear ? [] : rows)
  const box = $('#rows')
  box.replaceChildren()
  $('#count').textContent = found.length + ' commits'
  if (!found.length) box.append(el('div', 'empty', q ? 'No matches in loaded history' : 'No commits found'))
  found.forEach((row, i) => {
    const node = el('button', 'commit')
    node.dataset.hash = row.hash
    if (!file) node.dataset.vscodeContext = JSON.stringify({
      webviewSection: 'commit', graphId, hash: row.hash, preventDefaultContextMenuItems: true
    })
    node.title = row.subject + '\n' + row.refs + '\n' + new Date(row.date).toLocaleString()
    const lane = lines[i] || { at: 0, color: 0, edges: [] }
    const chart = svg('svg', { width: width * 14 + 14, height: 34 })
    const x = pos => 14 + pos * 14
    for (const edge of lane.edges) {
      const a = x(edge.from), b = x(edge.to), y = edge.start ? 17 : 0, z = edge.end ? 17 : 34
      chart.append(svg('path', { d: 'M' + a + ' ' + y + ' C' + a + ' ' + ((y+z)/2) + ' ' + b + ' ' +
        ((y+z)/2) + ' ' + b + ' ' + z, stroke: colors[edge.color%6], 'stroke-width': 2, fill:'none' }))
    }
    chart.append(svg('circle', { cx:x(lane.at), cy:17, r:4, stroke:colors[lane.color%6],
      'stroke-width':2, fill:row.parents.length > 1 ? 'var(--vscode-editor-background)' : colors[lane.color%6] }))
    const message = el('span', 'line flex')
    if (row.refs) message.append(el('span', 'ref', row.refs.replace('HEAD -> ', '● ')))
    message.append(el('span', 'flex', row.subject))
    node.append(chart, message, el('span', 'person', row.author), el('span', 'time', ago(row.date)),
      el('code', 'sha', row.hash.slice(0, 8)))
    node.onclick = () => {
      hash = row.hash
      $('aside').hidden = true
      if (hash === pinned) pinned = undefined
      highlight()
      send('inspect')
    }
    box.append(node)
  })
  highlight()
}
function highlight() {
  selected?.classList.remove('selected')
  selected = [...document.querySelectorAll('.commit')].find(n => n.dataset.hash === hash)
  selected?.classList.add('selected')
}
$('#search').oninput = draw
$('#scope').onchange = () => {
  pinned = undefined
  send('scope', { all: $('#scope').value === 'all' })
}
$('#more').onclick = () => send('more')
$('#reload').onclick = () => send('refresh')
$('#compare').onclick = () => send('compare')
$('#copy').onclick = () => send('copy')
$('#pin').onclick = () => {
  pinned = hash
  $('#base').hidden = false
  $('#base span').textContent = hash.slice(0, 8) + ' → select another commit'
}
$('#clear').onclick = () => { pinned = undefined; send('inspect') }
window.addEventListener('message', ({data: m}) => {
  $('#error').hidden = m.type !== 'error'
  if (m.type === 'error') $('#error').textContent = m.text
  if (m.type === 'rows') {
    if (m.reset) $('#search').value = ''
    rows = m.rows
    graphId = m.graphId
    hash = m.hash
    file = m.file
    all = m.all
    pinned = m.pinned
    $('#title').textContent = file || m.repo
    $('#title').title = file || m.repo
    $('#scope').hidden = !!file
    $('#scope').value = all ? 'all' : 'head'
    $('#scope').options[1].textContent = m.branch || 'HEAD'
    $('#more').hidden = !m.more
    if (!rows.length) $('aside').hidden = true
    draw()
    selected?.scrollIntoView({ block: 'nearest' })
  }
  if (m.type === 'details' && m.row.hash === hash) {
    $('aside').hidden = false
    $('aside').scrollTop = 0
    const r = m.row
    $('#subject').textContent = r.subject
    $('#body').textContent = m.message.split(/\r?\n/).slice(1).join('\n').trim()
    $('#author').textContent = r.author
    $('#avatar').textContent = r.author.split(' ').map(s => s[0]).join('').slice(0,2).toUpperCase()
    $('#date').textContent = new Date(r.date).toLocaleString()
    $('#hash').textContent = hash.slice(0, 8)
    $('#base').hidden = !m.base
    $('#base span').textContent = m.base + ' → ' + hash.slice(0, 8)
    $('#changed').textContent = m.files.length + ' changed files'
    $('#files').replaceChildren(...m.files.map((item, index) =>
      fileButton(item, () => send('diff', { index, token:m.token }))))
  }
})
send('ready')
