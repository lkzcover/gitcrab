const vscode = require('vscode')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const { configureAuthor, discardChange } = require('../src/extension')
const { reader, workingSet } = require('../src/git')
const { deleteLocal } = require('../src/branches')
const pullAll = require('../src/pull')
const { rebase } = require('../src/rebase')
const wait = ms => new Promise(resolve => setTimeout(resolve,ms))
exports.run = async () => {
  const ext = vscode.extensions.getExtension('lkzcover.gitcrab')
  assert.ok(ext, 'VS Code must register GitCrab under its Marketplace ID')
  await ext.activate()
  const api = vscode.extensions.getExtension('vscode.git').exports.getAPI(1)
  const root = vscode.workspace.workspaceFolders[0].uri
  assert.ok(path.basename(root.fsPath).startsWith('gitcrab-fixture-'))
  const config = () => vscode.workspace.getConfiguration('gitcrab', root)
  const key = 'commitMessagePrompt'
  const prompt = 'Use Conventional Commits.\nWrite the subject in Russian.'
  assert.equal(config().inspect(key).defaultValue, '')
  const previous = config().inspect(key).globalValue
  try {
    await config().update(key, prompt, vscode.ConfigurationTarget.Global)
    assert.equal(config().get(key), prompt)
  } finally {
    await config().update(key, previous, vscode.ConfigurationTarget.Global)
  }
  assert.equal(config().get(key), previous ?? '')
  console.log('GitCrab prompt settings checks passed')
  const git = (...args) => execFileSync(api.git.path,args,{cwd:root.fsPath,encoding:'utf8'}).trim()
  for(let i=0; i<80 && !api.getRepository(root); i++) await wait(150)
  const repo = api.getRepository(root)
  assert.ok(repo)
  await repo.status()
  await vscode.commands.executeCommand('gitcrab.open')
  await wait(500)
  console.log('GitCrab fixture status', JSON.stringify(workingSet(repo)))
  assert.equal(workingSet(repo).length,4)
  const uri = vscode.Uri.joinPath(root,'timeline.js')
  const read = async ref => (await vscode.workspace.openTextDocument(api.toGitUri(uri,ref))).getText().trim()
  assert.equal(await read('HEAD'), 'const count = 1')
  assert.equal(await read(''), 'const count = 2')
  const change = file => workingSet(repo).find(f => f.file === file && f.group === 'changes')
  const confirm = { window: { showWarningMessage: (message, opts, label) => {
    assert.equal(opts.modal,true)
    return label
  } }, workspace:vscode.workspace }
  const timeline = change('timeline.js')
  const readTimeline = () => fs.readFileSync(uri.fsPath,'utf8').trim()
  await assert.rejects(discardChange(repo, workingSet(repo).find(f=>f.group==='staged'), confirm), /unstaged/)
  await assert.rejects(discardChange(repo,timeline, {workspace:{textDocuments:[{uri,isDirty:true}]}}), /unsaved/)
  await discardChange(repo,timeline,{workspace:vscode.workspace,window:{showWarningMessage:()=>undefined}})
  assert.equal(readTimeline(),'const count = 3')
  await assert.rejects(discardChange(repo,timeline,{workspace:vscode.workspace,window:{showWarningMessage:()=>{
    fs.writeFileSync(uri.fsPath,'const count = 4000\n')
    return 'Discard Changes'
  }}}), /File changed/)
  assert.equal(readTimeline(),'const count = 4000')
  await discardChange(repo,timeline,confirm)
  assert.equal(readTimeline(),'const count = 2')
  assert.equal(git('show',':timeline.js'),'const count = 2')
  assert.equal(git('show','HEAD:timeline.js'),'const count = 1')
  assert.equal(change('notes.md').status,'D')
  await discardChange(repo,change('notes.md'),confirm)
  assert.equal(fs.readFileSync(path.join(root.fsPath,'notes.md'),'utf8'),'draft\n')
  let trashTarget
  await discardChange(repo,change('palette.js'),{window:confirm.window,workspace:{
    textDocuments:[],fs:{delete:(target,options)=>{
      assert.deepEqual(options,{recursive:false,useTrash:true})
      trashTarget=target.fsPath
    }}
  }})
  assert.equal(trashTarget,path.join(root.fsPath,'palette.js'))
  console.log('GitCrab discard checks passed')
  fs.writeFileSync(uri.fsPath,'const count = 3\n')
  await repo.status()
  await vscode.commands.executeCommand('vscode.diff', api.toGitUri(uri,''), uri, 'Unstaged')
  const tabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs.map(tab => tab.label))
  const before = tabs()
  assert.ok(ext.packageJSON.contributes.viewsContainers.panel.some(container => container.id === 'gitcrabGraph'))
  assert.ok((await vscode.commands.getCommands()).includes('gitcrab.commitGraph.focus'))
  await vscode.commands.executeCommand('gitcrab.graph')
  await wait(800)
  assert.deepEqual(tabs(), before)
  await vscode.commands.executeCommand('workbench.action.closePanel')
  await wait(200)
  await vscode.commands.executeCommand('gitcrab.graph')
  await wait(500)
  assert.deepEqual(tabs(), before)
  console.log('GitCrab panel opened and reopened without adding editor tabs')
  await vscode.commands.executeCommand('gitcrab.history', uri)
  await wait(800)
  assert.ok(vscode.window.tabGroups.all.flatMap(g => g.tabs).some(t => t.label.includes('History')))
  const palette = vscode.Uri.joinPath(root,'palette.js').fsPath
  await repo.add([palette])
  assert.equal(repo.state.indexChanges.length, 2)
  await repo.revert([palette])
  assert.equal(repo.state.indexChanges.length, 1)
  assert.ok(workingSet(repo).some(f=>f.file==='palette.js' && f.status==='?'))
  const author = { authorName: 'Sam Lee', authorEmail: 'sam@example.org' }
  for (const [field, value] of Object.entries(author)) {
    assert.equal(config().inspect(field).defaultValue, '')
    await config().update(field, value, vscode.ConfigurationTarget.Global)
  }
  let confirmations = 0
  const authorUI = { workspace: vscode.workspace, window: { showWarningMessage(message, options, save) {
    assert.ok(options.modal && options.detail.includes(root.fsPath))
    confirmations++
    return save
  } } }
  const check = () => assert.equal(repo.state.indexChanges.length, 1)
  assert.ok(await configureAuthor(repo, check, authorUI))
  assert.ok(await configureAuthor(repo, check, authorUI))
  assert.equal(confirmations, 1)
  assert.equal(git('config','--local','--get-all','user.name'), author.authorName)
  assert.equal(git('config','--local','--get-all','user.email'), author.authorEmail)
  await repo.commit('Stage only', { all:false, useEditor:false })
  assert.equal(git('log','-1','--format=%an <%ae>', '--'), 'Sam Lee <sam@example.org>')
  console.log('GitCrab author settings checks passed')
  assert.equal(git('show','HEAD:timeline.js'),'const count = 2')
  assert.match(git('diff','--','timeline.js'), /count = 3/)
  assert.ok(git('status','--short').includes('palette.js'))
  await repo.createBranch('test-branch',true)
  assert.equal(repo.state.HEAD.name, 'test-branch')
  await repo.checkout('main')
  assert.equal(repo.state.HEAD.name, 'main')
  assert.ok((await repo.getRefs({pattern:'refs/heads/'})).some(r=>r.name==='feat/timeline'))
  const remote = require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(), 'gitcrab-remote-'))
  git('init','--bare','-q','-b','main',remote)
  git('remote','add','local',remote)
  await repo.status()
  await repo.push('local','refs/heads/main:refs/heads/main',true)
  assert.equal(repo.state.HEAD.upstream.name, 'main')
  assert.equal(repo.state.HEAD.upstream.remote, 'local')
  const source = reader(api.git.path, root.fsPath)
  const pushCount = () => source.pushCount(repo.state.HEAD, 'local')
  assert.equal(await pushCount(), 0)
  await repo.add([uri.fsPath])
  await repo.commit('Update timeline', { all:false, useEditor:false })
  assert.equal(await pushCount(), 1)
  const checkRepo = () => assert.equal(api.getRepository(root)?.rootUri.fsPath, root.fsPath)
  await repo.createBranch('cleanup', false)
  await repo.setBranchUpstream('cleanup', 'refs/remotes/local/main')
  const cleanup = (await source.branchList()).find(b => b.name === 'cleanup')
  assert.equal(cleanup.tracking, 'refs/remotes/local/main')
  const prompts = []
  await deleteLocal(repo, source, cleanup, checkRepo, {
    showWarningMessage(message, options, label) {
      prompts.push(label)
      assert.ok(options.modal && options.detail.includes(root.fsPath))
      return label
    }
  })
  assert.deepEqual(prompts, ['Delete Local Branch', 'Force Delete Local Branch'])
  assert.ok(!(await source.branches()).some(b => b.name === 'cleanup'))
  assert.equal(git('rev-parse', 'refs/remotes/local/main'), git('rev-parse', 'HEAD^'))
  assert.equal(git('branch', '--show-current'), 'main')
  console.log('GitCrab local branch deletion checks passed')
  await repo.push('local','refs/heads/main:refs/heads/main')
  assert.equal(await pushCount(), 0)
  console.log('GitCrab push count checks passed')
  await repo.fetch()
  await repo.pull()
  const refs = await repo.getRefs({pattern:'refs/remotes/'})
  assert.ok(refs.some(r=>r.type===1 && r.name==='local/main'))
  await repo.createBranch('review', true, 'refs/remotes/local/main')
  await repo.setBranchUpstream('review', 'refs/remotes/local/main')
  assert.equal(repo.state.HEAD.upstream.name, 'main')
  await repo.checkout('main')
  const beforePull = git('rev-parse', 'HEAD')
  await repo.createBranch('publish', true)
  await repo.add([palette])
  await repo.commit('Add palette upstream', { all:false, useEditor:false })
  const tip = git('rev-parse', 'HEAD')
  await repo.push('local','refs/heads/publish:refs/heads/main',false)
  await repo.checkout('main')
  const tree = path.join(root.fsPath + '-linked')
  git('worktree', 'add', '-q', '-b', 'linked', tree, 'main')
  await repo.setBranchUpstream('linked', 'local/main')
  await repo.checkout('test-branch')
  fs.writeFileSync(uri.fsPath, 'const count = 22\n')
  await repo.add([uri.fsPath])
  await repo.commit('Divergent change', { all:false, useEditor:false })
  const divergent = git('rev-parse', 'HEAD')
  await repo.setBranchUpstream('test-branch', 'local/main')
  await repo.checkout('main')
  fs.writeFileSync(uri.fsPath, 'staged\n')
  await repo.add([uri.fsPath])
  fs.writeFileSync(uri.fsPath, 'unstaged\n')
  await repo.status()
  const runPullAll = async (dirty = false) => Object.fromEntries((await pullAll(repo, source, {
    active: () => true, unsaved: () => dirty, progress: () => {}
  })).map(row => [row.name, row.detail || row.status]))
  const results = await runPullAll()
  assert.equal(results.review, 'Updated')
  assert.equal(results.linked, 'In another worktree')
  assert.equal(results['test-branch'], 'Diverged')
  assert.equal(results['feat/timeline'], 'No upstream branch')
  assert.match(results.main, /Local changes/)
  assert.equal(git('rev-parse', 'review'), tip)
  assert.equal(git('rev-parse', 'linked'), beforePull)
  assert.equal(git('rev-parse', 'test-branch'), divergent)
  assert.equal(git('rev-parse', 'HEAD'), beforePull)
  assert.equal(git('show', ':timeline.js'), 'staged')
  assert.equal(readTimeline(), 'unstaged')
  await repo.revert([uri.fsPath])
  await repo.restore([uri.fsPath], { staged: false })
  await repo.setConfig('merge.ff', 'false')
  assert.match((await runPullAll(true)).main, /Local changes/)
  assert.equal(git('rev-parse', 'HEAD'), beforePull)
  const clean = await runPullAll()
  assert.equal(clean.main, 'Updated')
  assert.equal(clean.review, 'Up to date')
  assert.equal(git('rev-parse', 'HEAD'), tip)
  assert.equal(git('branch', '--show-current'), 'main')
  assert.equal(git('status', '--porcelain'), '')
  console.log('GitCrab Pull All checks passed')

  await repo.createBranch('topic', true)
  const file = vscode.Uri.joinPath(root, 'conflict.txt')
  async function addLine(line) {
    fs.writeFileSync(file.fsPath, line + '\n')
    await repo.add([file.fsPath])
    await repo.commit(line, { all: false, useEditor: false })
  }
  await addLine('upstream')
  const target = repo.state.HEAD.commit
  await repo.checkout('main')
  await addLine('local')
  let calls = 0
  const messages = []
  const options = {
    ui: {
      workspace: vscode.workspace, WorkspaceEdit: vscode.WorkspaceEdit, Range: vscode.Range,
      ProgressLocation: vscode.ProgressLocation,
      window: {
        withProgress: vscode.window.withProgress, showTextDocument: vscode.window.showTextDocument,
        setStatusBarMessage: vscode.window.setStatusBarMessage,
        showWarningMessage(message, opts, label) {
          messages.push(message)
          return label
        }
      }
    },
    valid: () => true, current: () => true, source: reader(api.git.path, root.fsPath),
    agent: { label: 'Test' }, ask(prompt) {
      calls++
      assert.match(prompt, /upstream/)
      assert.match(prompt, /local/)
      return '["combined"]'
    }
  }
  await rebase(repo, target, options)
  assert.match(messages[0], /Rebase main onto topic/)
  assert.equal(calls, 1)
  assert.match(messages.at(-1), /edited 1 of 1/)
  const draft = await vscode.workspace.openTextDocument(file)
  assert.equal(draft.getText(), 'combined\n')
  assert.ok(repo.state.rebaseCommit)
  assert.equal(repo.state.mergeChanges.length, 1)
  assert.ok(git('ls-files', '-u', '--', 'conflict.txt'))
  await draft.save()
  await repo.rebaseAbort()
  assert.equal(git('show', 'HEAD:conflict.txt'), 'local')
  await repo.createBranch('clean-rebase', true, git('rev-parse', 'topic^'))
  await rebase(repo, target, options)
  assert.equal(git('rev-parse', 'HEAD'), target)
  assert.equal(repo.state.HEAD.name, 'clean-rebase')
  assert.equal(calls, 1, 'A clean rebase must not contact the agent')
  console.log('GitCrab rebase conflict checks passed')
  console.log('GitCrab host checks passed')
}
