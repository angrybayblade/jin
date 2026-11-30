# Releasing

How jin is versioned, and how a version reaches your Mac and your machines.

## Versions

jin follows [semantic versioning](https://semver.org), and is pre-1.0: a minor version (0.1 →
0.2) can change anything.

- A release is an annotated tag, `vX.Y.Z`, with a GitHub release made from it.
- A release candidate is `vX.Y.Z-rc.N`, tagged on the commit being tried before `vX.Y.Z`. A
  candidate for a version always comes before the version itself: `v0.2.0-rc.1` precedes
  `v0.2.0`.
- The version jin reports, on your Mac and on each machine, is `git describe` of the commit it
  runs: `v0.1.0` on a tag, `v0.1.0-123-g11f7f5e` 123 commits after it. A machine running an
  older commit than your Mac says **Update available**.

The latest release is 0.1.0; 0.2.0 is next.

## Making a release

1. `bun run check` passes, and CI is green on the commit.
2. In [CHANGELOG.md](../CHANGELOG.md), **Unreleased** becomes the version, with its date.
3. Tag it, with a short summary of what changed as the message:
   ```bash
   git tag -a v0.2.0 -m "jin 0.2.0: …"
   git push origin v0.2.0
   ```
   A candidate is the same with `v0.2.0-rc.1`. No workflow runs on tags; CI runs on `main` and
   pull requests.
4. For a release (not a candidate), make the GitHub release from the tag:
   `gh release create v0.2.0 --notes-file <notes>`.

## Updating your Mac and machines

- **Your Mac**: `scripts/release-local.sh` builds the commit you have checked out, installs
  `~/Applications/jin.app` and restarts jin's services. `JIN_REF=<commit>` builds another one.
- **A machine**: **Update jin** on its page copies your Mac's jin to it and restarts its daemon
  (agent sessions there resume). From a checkout, `scripts/deploy-machine.sh <ssh-host>` does the
  same for the committed daemon, without rebuilding the app.
- **The home** updates the same way as any machine.
