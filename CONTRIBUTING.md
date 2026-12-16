# Contributing

Thanks for your interest in contributing to Software Factory. The project is under active pre-1.0 development (current version `0.2.1`), and we welcome bug reports, design feedback, documentation improvements, and pull requests.

Join our [Discord community](https://discord.gg/sH6g2jAQk) to ask questions, share ideas, and meet other contributors.

Please read our [Code of Conduct](CODE_OF_CONDUCT.md) before participating, and report security vulnerabilities privately via [SECURITY.md](SECURITY.md).

## Good first areas

- **Sandbox adapters.** Implement `SandboxProvider` for a new provider in `packages/sandbox/adapters/<name>`, and make it pass the shared conformance suite. The adapter guide lives in `packages/sandbox/README.md`.
- **Domain packs.** New workflow templates, gates and artifact renderers.
- **Harness drivers.** Drivers for more agent CLIs behind the `HarnessDriver` interface.

## Your first pull request

You need git, [Bun](https://bun.sh) 1.4.5 or newer, and Node.js 24. The commands below select Node with [nvm](https://github.com/nvm-sh/nvm#installing-and-updating); if you already have Node 24 another way, skip the nvm line. This path needs no Docker, API keys or agent CLIs.

1. Pick an open [`good first issue`](https://github.com/agentrail-co/software-factory/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or [`help wanted`](https://github.com/agentrail-co/software-factory/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) issue. Read its comments to see whether someone has claimed it, and search the [open pull requests](https://github.com/agentrail-co/software-factory/pulls) for its number. If it's free, comment that you're taking it.
2. Fork the repository on GitHub, then clone your fork and create a branch:

   ```sh
   git clone https://github.com/<your-username>/software-factory.git
   cd software-factory
   git switch -c my-change
   ```

3. Install the dependencies and run one small test file on both runtimes. nvm reads the Node version from `.nvmrc`; run `nvm use` again in each new shell.

   ```sh
   source ~/.nvm/nvm.sh && nvm install && nvm use
   bun install --frozen-lockfile
   bun run test packages/harness/test/jsonl.test.ts   # Vitest on Node 24
   bun test packages/harness/test/jsonl.test.ts       # Bun's own test runner
   ```

   Both commands should report no failures.
4. Make your change. While you work, run the test files next to it with the same two commands.
5. Run the full check. The focused tests are only for quick feedback; a pull request needs this to pass:

   ```sh
   bun run check
   ```

6. Commit with a [DCO sign-off](#sign-off-your-commits) and push to your fork:

   ```sh
   git add <files-you-changed>
   git commit -s -m "Describe your change"
   git push -u origin my-change
   ```

7. Open a pull request against `main`. Fill in the [template](.github/PULL_REQUEST_TEMPLATE.md) with what changed, why, and the commands you ran.

## Ground rules

- Read [AGENTS.md](AGENTS.md); its toolchain and code-style rules apply to humans too.
- `bun run check` must pass.
- Copied third-party code needs an entry in [THIRD_PARTY.md](THIRD_PARTY.md).
- Open a pull request against `main`. It merges once the `CI passed` check is green.

## License

The project is licensed under the [Apache License 2.0](LICENSE). By contributing, you agree that your contribution is licensed under it too (section 5 of the license). You keep the copyright on your work.

## Sign off your commits

We use the [Developer Certificate of Origin](https://developercertificate.org/) (DCO) instead of a contributor license agreement. Signing off a commit certifies that you wrote it, or otherwise have the right to submit it under the project's license. Add the sign-off with `-s`:

```sh
git commit -s -m "Fix the lease renewal race"
```

That appends a line with the name and email from your git config, which must match the commit's author:

```text
Signed-off-by: Your Name <you@example.com>
```

The `DCO sign-off` CI job checks every commit in a pull request. If it fails, add the missing sign-offs and force-push:

```sh
git rebase --signoff origin/main
git push --force-with-lease
```
