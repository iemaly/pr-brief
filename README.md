# pr-brief

**A reviewer's brief for any pull request: what needs a human, what is noise, and the risky lines to read first.**

Big PRs now arrive fast, often from an agent's first draft. Most of the diff is lockfile churn, generated files and renames, and the 20 lines that matter (a dropped column, an auth check, a deleted test) hide in the middle.

`pr-brief` reads the diff of your branch and tells you where to look.

```bash
npx pr-brief
```

No install, no LLM, no API key. Nothing leaves your machine. Node 18.17+ and git.

![pr-brief report](docs/demo.png)

## What it tells you

- **The real size.** `14 files · +417 −340 · ~56 lines need a human`. Lockfiles, snapshots, minified and vendored files, pure renames and binaries are counted as noise.
- **Risk flags**, with `file:line`:
  - new, removed and upgraded dependencies (`package.json`, `composer.json`, `requirements*.txt`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `Gemfile`)
  - database migrations, and destructive ones (`DROP COLUMN`, `dropColumn`, `remove_column`, `truncate`)
  - changes to auth and security code (`auth`, `login`, `permission`, `policy`, `crypto`, `token`, `session`, `middleware`, `.env*`)
  - CI workflow changes, and failures silenced with `|| true` or `continue-on-error`
  - deleted tests, removed test cases, `.skip` / `xit` / `@skip` / `markTestSkipped`, and `.only`
  - source changed with no test changed
  - strings that look like secrets (the value is never printed)
  - debug leftovers: `console.log`, `debugger`, `dd(`, `var_dump`, `print(` in Python, `binding.pry`
  - new `TODO`, `FIXME` and `HACK` comments
  - removed `catch` / `except` blocks
  - very large files, huge hunks and very long new functions
  - files made executable
- **A review order.** Risky files first, then source, tests, config and docs. Noise goes in a "skim or skip" list at the end.

## Usage

```bash
npx pr-brief              # this branch vs origin/main (or origin/master, main, master)
npx pr-brief develop      # vs another branch or commit
npx pr-brief --staged     # what you are about to commit
npx pr-brief --pr 123     # a GitHub PR, via the gh CLI
```

The default base is the merge-base of `HEAD` with the first of `origin/main`, `origin/master`, `main`, `master` that exists, so you see only what your branch changed. Committed work is compared; uncommitted edits are not included (use `--staged` for those).

## Options

```
[base]            Branch or commit to compare with
--staged          Brief the staged changes instead of the branch
--pr <number>     Brief a GitHub pull request (needs the gh CLI)
--md              GitHub markdown, ready to paste into the PR description
--json            Machine-readable output
--fail-on <level> Exit 1 if any flag is at this level or above (high, medium, low)
```

## Paste it into the PR

```bash
npx pr-brief --md | pbcopy          # macOS
npx pr-brief --md | xclip -sel c    # Linux
```

You get the headline, a table of flags, the review order as checkboxes, and the noise folded away in a `<details>` block.

## Use it in CI

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
- run: npx pr-brief origin/${{ github.base_ref }} --fail-on high
```

High-level flags are destructive migrations, auth and security files, deleted test files and likely secrets. `fetch-depth: 0` gives git the history it needs to find the merge-base.

## How it decides

Plain rules on paths and on the added and removed lines. No model, no guessing about intent.

- Files are bucketed by path patterns, `linguist-generated` / `linguist-vendored` in `.gitattributes`, and "generated" / "DO NOT EDIT" header comments.
- It runs `git diff -M` with `--numstat`, `--name-status` and the full patch, all read-only.
- A flag means "look here", not "this is wrong". A new `session.js` is fine; it is just worth a second pair of eyes.

Zero dependencies. Under 1,000 lines of plain JavaScript you can read in one sitting.

## License

MIT
