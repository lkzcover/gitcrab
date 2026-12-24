# GitCrab

Review changes and stage files in the VS Code sidebar. Let Copilot, Claude Code, or Codex draft your commit message, then review it before committing. Explore branches in the commit graph or follow a single file through renames.

![Choose Codex in GitCrab, click the sparkle button to generate a commit message, then review the draft and commit the two staged files.](docs/marketplace/gitcrab.gif)

[Get started](#installation) · [12-second demo (MP4)](https://raw.githubusercontent.com/lkzcover/gitcrab/main/docs/marketplace/gitcrab.mp4) · [Report an issue](https://github.com/lkzcover/gitcrab/issues)

_This demo uses a sample project and a simulated agent response._

## Explore the commit graph

Click a recent commit or **Commit graph** in the sidebar. Follow the colored lines to see where branches split and merge. Select a commit to see its author, message, and changed files.

In **Changed Files**, click a folder to collapse or expand it. GitCrab combines nested folders with a single child into one row and remembers collapsed folders separately for each commit and comparison while the view is open. Click a file to open its diff against the commit’s first parent or the selected comparison base.

![Dark theme showing the hourly forecast branch, its merge into main, and the five files changed by the selected commit.](docs/marketplace/commit-graph.png)

The graph opens next to **Terminal**. Drag the **Commit Graph** tab to move it, or run **GitCrab: Commit Graph** to focus it again. Search the loaded commits by message, author, SHA, or ref name. GitCrab loads 150 commits at a time.

In a narrow panel, long branch labels and commit subjects end with an ellipsis. Hover over a row or focus it with Tab to see the full subject, branch names, author and date. Press Escape to dismiss the tooltip.

### Rebase the current branch

Save your edits and commit or stash your changes first. In **Commit Graph**, select **All branches**, then right-click the tip of the branch you want to build on. For example, while working on `feature`, right-click `main` to replay your work on top of `main`. If several branches point to the same commit, choose one. You can also target a commit without a branch label. Check the repository, branch and commit before confirming. Rebasing can rewrite history.

- **Rebase On** runs the rebase and leaves any conflicts for you to resolve.
- **Rebase On with AI** uses the agent selected next to ✨ in the sidebar. If Git stops for conflicts, GitCrab sends the relative file paths, conflict blocks and nearby text to that agent and applies suggested edits inside the markers. A clean rebase sends nothing to the agent.

Review the edits in the opened files. Resolve remaining conflicts manually, including binary files, files over 1 MiB and requests over 60,000 characters per file. Save and stage each resolved file, then continue the rebase in **Source Control** or choose **Git: Abort Rebase**. AI assistance runs at the first stop only. It never stages files or continues the rebase.

## Trace a file through renames

Right-click a file and choose **GitCrab: File History**. The editor opens a tab with the file’s history on the current branch. To compare two revisions, click **Select for comparison** on the first commit, then select the second.

![Light theme showing the history of forecast.ts, its earlier name weather.ts, and a comparison between v1.2 and main.](docs/marketplace/file-history.png)

- **Compare branches.** Click **Compare** to see the difference between a branch tip and `HEAD`, including changes on both sides since the branches diverged.
- **Check a single line.** Run **GitCrab: Toggle Line Blame** to see who last changed the line under your cursor in a saved file. Run it again to hide the annotation.

## Installation

GitCrab requires VS Code 1.100 or later, Git on your system, the built-in Git extension enabled, and a trusted workspace.

In **Extensions**, search for `@id:lkzcover.gitcrab` and click **Install**. To install a local package, choose **Extensions → … → Install from VSIX…**.

If you used an earlier build under a different extension ID, disable it to avoid duplicate views. Copy any custom commit prompt to `gitcrab.commitMessagePrompt` and update your keybindings to use the `gitcrab.` command prefix.

## Review and commit changes

Click the GitCrab icon in the Activity Bar or run **GitCrab: Open Changes** from the Command Palette (**⌘⇧P** on macOS or **Ctrl+Shift+P** on Windows and Linux). Use the dropdown at the top to select a repository, including a nested one.

1. **Review a file.** Click its name to open a diff. **Changes** compares the index with your working tree. **Staged** compares `HEAD` with the index. If you edit a file after staging it, the file appears in both groups. To open the file itself, hover over it and click the arrow.
2. **Stage your edits.** Save the file and click **+** to stage it. Click **−** to unstage it while keeping your edits. The button in a group header applies to every file in that group. To resolve a conflict, open the file, fix the conflict, save the file, and confirm staging.
3. **Commit.** Type a message or edit a generated draft. Click **Commit staged** or press **⌘Enter** on macOS or **Ctrl+Enter** on Windows and Linux. The commit includes only staged changes. Git hooks run as usual.
4. **Sync with a remote.** The number next to **Push** shows how many commits your branch is ahead of its upstream. Use **Fetch** to update the local copy of the remote branches. GitCrab asks for confirmation before pulling or pushing.

Before the first push, if there’s one remote, GitCrab compares your branch with the remote branch of the same name. For a new branch, it counts commits missing from all branches on that remote. If you have multiple remotes, choose one when you push. The count stays hidden until the destination is known or if there’s nothing to push.

### Pull all local branches

Click the arrow next to **Pull**, choose **Pull All**, and confirm the repository. GitCrab fetches the tracked remotes and fast-forwards local branches to their respective upstreams without switching branches, merging or rebasing. The regular **Pull** button still updates only the current branch.

GitCrab skips branches that are ahead, have diverged, lack a remote upstream or are checked out in another worktree. It also skips the current branch if there are local changes, untracked files, unsaved edits, or an incoming file would overwrite an ignored file. If the built-in Git extension lacks support for safely updating the current branch, GitCrab skips it and continues with the others.

The notification shows how many branches were updated, already up to date, skipped or failed. Choose **Show Details** for each branch’s result.

### Browse changed files

Click a folder to collapse or expand it independently in **Staged** and **Changes**. GitCrab combines nested folders with a single child and no files into one row. For example, `abc/def/1.go` and `abc/def/2.go` appear under `abc/def`.

### Set your commit author

If Git is missing your name or email, click **Open Author Settings** in the error notification. Your commit message stays in the sidebar. You can also open VS Code Settings and search for `@ext:lkzcover.gitcrab author`.

1. Enter **Author Name** (`gitcrab.authorName`) and **Author Email** (`gitcrab.authorEmail`) on this machine. Leave either field blank to keep Git’s value.
2. Click **Commit staged**. If a value differs, review the repository path and the proposed settings.
3. Choose **Save and Commit** to save the values as `user.name` and `user.email` in that repository. **Use Current Git Settings** skips the changes for this commit.

Saved values also apply to other Git clients in the same repository. Clearing the fields in VS Code leaves previously saved Git settings in place. GitCrab never changes your global Git configuration.

For other Git errors, click **Show Git Output** in the notification or run **Git: Show Git Output** from the Command Palette to inspect the failed command.

### Discard unstaged changes

In **Changes**, click **↶** next to **+** to discard a file’s unstaged edits or restore a deleted file from the index. Staged changes stay intact. For an untracked file, click the trash icon to move it to the Trash. GitCrab asks for confirmation each time. Save or revert any unsaved edits in the editor first.

## Generate commit messages

Use the arrow next to ✨ in the commit message field to choose an agent. GitCrab defaults to **Copilot** when available and remembers your selection across repositories in the current VS Code profile. Hover over ✨ to see the selected agent. If it becomes unavailable, GitCrab prompts you to choose another.

Click ✨ **Generate Commit Message** to draft a message. GitCrab asks before replacing an existing draft. **Your prompt and changes may be sent to the selected service.** Review them before generating a message.

- **Copilot** uses the built-in **Source Control** command by default. With a custom prompt, GitCrab sends the diff to a Copilot model through the VS Code Language Model API. VS Code may ask for permission the first time.
- **Claude Code** and **Codex** require `anthropic.claude-code` and `openai.chatgpt`, respectively. Sign in to the service you want to use. GitCrab runs the command-line tool bundled with the selected extension and does not use your current chat history.

For Claude Code, Codex, and Copilot with a custom prompt, GitCrab sends only the staged diff when the index contains changes. Otherwise, it sends changes to tracked files and the names of untracked files. Stage a new file to include its contents.

For diffs over 60,000 characters, GitCrab asks the selected agent to summarize the changes in parts, then write one commit message from the summaries. Your custom prompt applies to the final message. This uses multiple requests and can take longer. You can cancel from the progress notification. If generation fails or you cancel, GitCrab keeps your existing draft.

### Customize the prompt

Choose **Configure Commit Message Prompt…** from the arrow menu or search for `gitcrab.commitMessagePrompt` in Settings. Use **User** for all projects in your profile or **Workspace** for the current project. For example, try the following prompt.

> Use Conventional Commits. Return only a subject line of up to 60 characters.

VS Code saves the setting automatically. GitCrab uses it the next time you generate a message and appends the diff or summaries for you. Clear the setting to restore the default behavior.

## Branches and worktrees

Click the current branch name or run **GitCrab: Switch Branch** to open the branch tree in the sidebar. Expand folders such as `feature/ui`, or use **Show as list** to see full branch names. Search looks through all groups, including collapsed folders.

Select a branch to preview its latest commit, age and upstream status. Click **Switch branch** to check it out. From the search field, use the arrow keys to select a result and **Enter** to switch. **Esc** clears the search, then returns to Changes. The back arrow also returns to Changes. Your commit draft stays in place.

- **Local** shows local branches and marks the current one with a check. **↑** counts commits ahead of the upstream and **↓** counts commits behind. A broken link means a remote branch has the same name but is not the configured upstream.
- **Remote only** lists remote branches without a local copy. Select one, click **Create & switch**, and confirm the name of the new tracking branch. To create a branch from the current commit, use **+** in Changes.
- **Upstream gone** lists local branches whose remote tracking reference is missing. The picker uses local Git data. Run **Git: Fetch (Prune)** to refresh remote branches and clear stale references.

To delete a local branch, click the trash icon on its row and confirm. GitCrab asks again if the branch is not fully merged into `HEAD` or Git rejects a normal deletion because of unmerged commits. Force deletion can make those commits unreachable. The remote branch is kept, and the list refreshes with your filter in place. The current branch and branches reserved by other worktrees have no delete button.

- **In another worktree** means the branch is already checked out elsewhere. GitCrab shows the path. Click **Open in New Window** to open that folder in VS Code. You can compare the branch with `HEAD` without switching.
- **Missing worktree** means Git considers a worktree record stale. Run `git worktree list` and `git worktree prune --dry-run --verbose` in the selected repository. If every worktree listed for removal is permanently gone, run `git worktree prune` and select the branch again. If you moved a folder or disconnected a drive, restore access to the worktree first.

## Privacy

GitCrab runs locally, requires no GitCrab account, and sends no telemetry. Remote operations and hooks use your Git configuration. If you generate a commit message, your prompt and changes may be sent to the selected service. To disable GitCrab, open **Extensions**, find **GitCrab**, and select **Disable**.

## Development

Open the extension folder in VS Code and press **F5**. The JavaScript runs without a build step. Testing and packaging require Node.js 22.12 or later and npm.

Run `make` or `make build` to build the VSIX package. If the local `vsce` executable is missing, Make runs `npm ci` to install dependencies. The package is written to `./builds/gitcrab-<version>.vsix` using the version from `package.json`.

To run the tests from a fresh checkout, use the following commands.

```sh
npm ci
npx playwright install chromium
npm test
sh test/host.sh
```

The last command runs the VS Code integration test on macOS. It starts a separate VS Code process with a temporary profile and a test repository. The test uses a local bare repository as the remote for push, pull, and fetch. Your working repository stays untouched.
