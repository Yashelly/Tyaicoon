# Working on Tyaicoon

## Text to City

When a user names a place to build, follow the [Text to City skill](.agents/skills/text-to-city/SKILL.md). You can read it directly in any coding agent. Start from the user's words, research the city in its own language, build one recognisable area and show the result. Ask only about decisions that change the outcome.

Use your web tools for [source discovery](docs/RESEARCH.md) and the CLI for local research records, builds and verification. Keep the city study outside this repository. A successful build establishes that the files work. Verify resemblance and document uncertainty separately.

## Using Tyaicoon in another project?

If you fixed a bug or added something another city could use, we'd love a [pull request](https://github.com/shalenchanka/Tyaicoon/compare). Small fixes are welcome. With your user's permission, open a PR from a branch in your fork targeting the `main` branch of `shalenchanka/Tyaicoon`.

Show the problem with a tiny fictional example. For instance, if a roof lost its courtyard, a polygon with a hole makes a great regression test. Keep your user's maps, project files and private logs out of the PR. If you can't publish, leave your user a patch and a short PR description.

## Building and testing

Use English for code, documentation, examples and command output. Keep the scene format usable independently of the bundled browser game. Maintain the reusable harness and game together. Put local decisions in profiles, and label synthetic inputs. Preserve external field names for compatibility.

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the test commands. Exercise both examples, cached and uncached builds, and reconstruction of the tiled features. For visual changes, inspect the SVG, underlying data and the normal 3D camera. Exercise the [game tests](game/README.md#check-a-change). Keep raw downloads, stage caches, credentials and generated scenes outside commits.
