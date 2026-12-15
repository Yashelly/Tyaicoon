---
name: text-to-city
description: Use Tyaicoon to turn a place name or city brief into a researched, reproducible district scene. Use when someone asks to recreate a real city, scout data for a neighbourhood, extend a district or connect the resulting tiles to a viewer.
---

# Text to City

Take the user's place and priorities all the way to a local preview when the inputs permit. Work from the Tyaicoon root containing `city` and `harness/`. Follow [the setup instructions](../../../README.md#build-your-first-district) if dependencies are missing.

## Interpret the request

Resolve the place, time period and intended use from the conversation and local project. For a whole city choose a first recognisable block or corridor and explain what will come next. Respect an explicit boundary. Ask a short question if two places fit, the date changes the townscape or a trade-off genuinely changes the result. Find coordinates, data providers and tools yourself.

## Research and build

1. Follow [the research guide](../../../docs/RESEARCH.md). Reuse an existing study or run `./city research start` outside the checkout. Put the user's brief, date, bounds and recognisable features in `BRIEF.md`. Use available web search and browser tools in the local language. Open primary records and check coverage, terms and dates. Fill `sources.json` as you go. When web access is missing, work with supplied files and identify the specific gap.
2. Obtain a small complete XML extract using a permitted source. `./city research query` can prepare the query. Keep originals outside Git. Follow [the build guide](../../../docs/BUILD.md) for `area.json` and optional inputs. Run `./city research review STUDY --area PROFILE`. Reconcile unmatched inputs, inspect named buildings and record unsupported layers. Keep unverified leads out of the build.
3. Run `./city stages` and `./city build PROFILE --tiles --preview`. [Select the builders](../../../docs/BUILD.md#choose-the-builders-for-your-place) for the requested details, terrain, traffic and schedules as evidence and scope allow. Use `./city verify ID-tiles --against ID` and repeat the build to check the cache and scene hash. Replace PROFILE and ID with the actual path and area ID.
4. Open the SVG, compare the ordinary roofs, landmark silhouette, street connections and shoreline with dated references and inspect feature properties. Fix generic issues in the harness, local measurements in the profile. Record remaining estimates and the next area. Label a synthetic demonstration explicitly if real inputs are unavailable.
5. Follow [the viewer and deployment guide](../../../docs/DEPLOY.md) to stage a local package. If a compatible renderer is available, load the [version 3 manifest](../../../docs/SCENES.md), test the normal camera and check network errors. Keep the SVG and 3D results distinct. Publish only within the user's authorization.

Show the preview first. Include the exact place and coverage, rebuild command, sources and gaps, verified checks, paths to the scene and package, and the next meaningful choice in the user's language.
