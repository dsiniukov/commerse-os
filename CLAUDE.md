# CLAUDE.md

Claude Code instructions for commerse-os. The repository owner controls this file.

Read `AGENTS.md` first and follow it. It is the single set of agent rules for this repository, including the v0.2.0 section, and this file does not repeat it. If the two disagree, `AGENTS.md` wins.

Rules specific to Claude Code:

- **v0.2.0 work:**
  - Read `docs/releases/v0.2.0-plan.md` and the `docs/reliability/` documents before you change behavior.
  - Work on one milestone, then stop and report.
  - Do not start the next milestone without the owner's explicit approval.
- **Git is read-only for agents:**
  - Never stage files, commit, push, or create branches, tags, releases, or pull requests.
  - Never amend, rebase, or merge, and never change Git configuration.
  - Suggest a commit message instead.
- **Verification uses the Makefile gates** (`make lint`, `make typecheck`, `make test`, `make build`, `make compose-config`, `make e2e`, `make clean-start`, and `make lab` once it exists). Docker work happens only in the disposable projects they use (`commerse-os-test`, `commerse-os-cypress`, `commerse-os-smoke`, `commerse-os-lab`). Never delete the volumes of the demo project `commerse-os`.
- **Reports** use PASS, FAIL, BLOCKED, or NOT RUN for each check, and give the command and its exit code. They cite the failure-mode IDs (FM-xx) and test IDs (R-xx) a change covers.
