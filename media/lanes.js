// A lane follows the first parent until it joins another visible lane.
function layout(rows) {
  let lanes = [], next = 0, width = 1
  const lines = rows.map(row => {
    const before = [...lanes]
    let at = lanes.findIndex(l => l.hash === row.hash)
    if (at < 0) {
      at = lanes.length
      lanes.push({ hash: row.hash, color: next++ })
    }
    const [node] = lanes.splice(at, 1)
    let insert = at
    row.parents.forEach((hash, i) => {
      if (!lanes.some(l => l.hash === hash)) {
        lanes.splice(insert++, 0, { hash, color: i === 0 ? node.color : next++ })
      }
    })
    width = Math.max(width, before.length, at + 1, lanes.length)
    const edges = before.map((l, i) => ({
      from: i, to: l === node ? at : lanes.indexOf(l), color: l.color, end: l === node
    }))
    for (const hash of row.parents) {
      const to = lanes.findIndex(l => l.hash === hash)
      edges.push({ from: at, to, color: lanes[to].color, start: true })
    }
    return { at, color: node.color, edges }
  })
  return { lines, width }
}
if (typeof module !== 'undefined') module.exports = layout
