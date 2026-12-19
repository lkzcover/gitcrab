# GitCrab

GitCrab is a VS Code 1.100+ extension with the ID `lkzcover.gitcrab`. It requires Git, the built-in `vscode.git` extension, and a trusted workspace. The JavaScript runs without a build step.

## Language and style

- Use `GitCrab` as the display name and `gitcrab` for the package name and command prefix.
- Write all code and configuration comments and all instructions in `AGENTS.md` in English.
- Keep UI text and user documentation in `README.md` in English.
- Follow the surrounding code style. Use CommonJS in `src/`, native DOM APIs in webviews, and two spaces for indentation.

## Project structure

- `package.json` declares the `gitcrab.*` commands, views, menus, and files included in the VSIX. Keep IDs in sync with registrations in `src/extension.js` and the tests.
- `src/extension.js` handles repository selection, Git actions, diffs, webviews, and inline blame annotations.
- `src/git.js` reads history, changes, and blame data through the Git CLI. Its `workingSet` function groups files by status using the VS Code Git API.
- `media/changes.*` implements the sidebar. `media/graph.*` serves both the commit graph and file history. `media/lanes.js` computes the graph layout. Shared UI helpers and styles live in `media/ui.js` and `media/style.css`.

## Making changes

- Run `git status --short` before editing. Preserve the user's local changes, including untracked files.
- Use the `vscode.git` API for writes. For Git CLI reads, pass arguments separately to `execFile`, keep `--literal-pathspecs`, and separate paths from options with `--`.
- Verify the repository root and current state before changing files or the index. A file can have both staged and unstaged changes. Commit only staged changes. When discarding working tree edits, preserve the index and protect unsaved editor changes.
- Check both the sender and receiver when changing webview messages. Preserve the content security policy and script nonces. Render file names, branch names, and commit messages with `textContent`.
- When behavior changes, add a test and update the relevant instructions in `README.md`.

## Testing and packaging

Use Node.js 22.12+ and npm. For a clean setup, run `npm ci`, then `npx playwright install chromium`.

- `npm test` checks Git operations, graph layout, repository selection, and the UI in Chromium. Run `GITCRAB_PREVIEW=1 npm test` to capture UI screenshots.
- `sh test/host.sh` runs the VS Code integration test on macOS. It expects VS Code in `/Applications` and creates a temporary profile, a working repository, and a local bare remote. Test writes, including push and pull, only in test repositories.
- `make` or `make build` creates `./builds/gitcrab-<version>.vsix`. The Makefile runs `npm ci` if the local `vsce` executable is missing. When adding assets, check the manifest's `files` field and inspect the archive with `unzip -Z1 <filename>`.

Keep tests, `package-lock.json`, and this file in the repository. Use `.gitignore` to exclude local settings, installed dependencies, test screenshots, and VSIX packages.
