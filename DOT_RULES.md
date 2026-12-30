# Working Rules for Dot Tasks (`0711-drive`)

This file holds the standing rules for tasks handed to the dot in Slack. Task messages only add task-specific goals, acceptance checks, and a done word.

## 1. Branches, Pull Requests, and Git Identity
- Base branch: latest `v0.4-integration-review` unless the task explicitly names another base.
- Work only on your own `dot/<topic>` branch and open a pull request targeting `v0.4-integration-review`.
- Never touch `main` and never merge any pull request. Only the coordinator merges.
- Commit author and committer: `Dohun Lee <157103138+vbn930@users.noreply.github.com>`.
- Do not add `Co-Authored-By` or bot/agent trailers.
- Split commits logically. If the base branch moves while your PR is open, merge the latest base into your branch when requested or before final handoff.

## 2. Public Repository Hygiene & Honesty
- Never commit or post private photos, proprietary logos/trademarks, local machine paths, secrets, credentials, or internal notes.
- Do not raise limits, drop checks, or weaken assertions unless explicitly instructed in the task.
- Never guess missing facts, coordinates, licenses, or measurements. Write `not found` or `not checked` wherever true.

## 3. Performance & Technical Limits
- Mobile (phone): at most **120 draw calls**, **250,000 triangles**, **96 MiB textures**, **5 MiB** start download.
- Desktop: at most **6 MiB** start download, **120 ms** longest frame on real hardware (measured by the coordinator).
- Avoid new shader compilations after startup when state, time, weather, or LOD changes.
- Prefer shared materials/helpers; avoid unnecessary textures or extra dependencies.
- Keep tests deterministic and offline-capable (no live network calls in automated tests).

## 4. Verification Before Pushing
- Run all applicable local checks (build, unit tests, regeneration `--check`, license/manifest checks, and any headless browser checks you can run) and confirm they pass before pushing, to avoid preventable red GitHub runs.
- Wait for GitHub PR checks to pass before posting the final done reply (or report any failure/blocker honestly).
- Clearly label checks your environment cannot run (such as real-GPU frame times, Windows/Edge rendering, or real-phone checks) as `not checked`.

## 5. Final Reply in Slack
- Post **one** final reply in the task thread, starting with the exact done word requested (for example `TOPIC-DONE`).
- Include: PR link, branch and head commit, concise summary of changes, before/after metrics where relevant, exact test counts (`pass / fail / not checked`), and open caveats / `not checked` items.
- For visual changes, attach full-size screenshots (or a ZIP plus an overview image).
- If a task asks for `.patch` files instead of a PR, include the exact SHA-256 hash of each patch.

## 6. Models of Real Buildings and Signs
- Build the shape first in plain grey, then fit it to the reference photos **from the same camera**: `node tools/building-kit/kit.mjs photos <building> --photos <folder> --photo-out <folder>` (at least four marked points per photo, both folders outside Git, `--grey` for the first pass). Correct the model until the fit is inside the limits in `tools/building-kit/lib/photos.mjs`, then add detail.
- Use at least two photos from different sides when they exist. Say which photo could not be fitted and why; an approximate camera is not a fit.
- Before handing in, list the visible differences between photo and model yourself (outline, window rhythm and frames, material contrast, signs, roof edge, plant on the roof) and fix the large ones.
- Hand in per photo: photo, model and blend side by side, plus the fit error. Photos stay in Slack, never in Git.
- Near and far model must match in outline, colour and night light at the switch distance.
- Signs follow the real mounted sign in place, size, form and depth; only name and symbol are changed, drawn by yourself. No official logos or fonts.
