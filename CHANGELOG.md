# Changelog

What changed in ADE for the people who use it. Versions follow [semantic versioning](https://semver.org): the first
number changes when something you rely on stops working as before, the second with new features, the third with fixes
only. Before 1.0.0 a break raises the second number. `pnpm bump minor` (or `patch`, `major`) raises the version and
dates what is under Unreleased.

## Unreleased

## 0.2.1 - 2026-12-30

### Fixed

- An installed ADE never offers the fake agent, also when it is started from a terminal of a development copy.
- New bench no longer names the fake agent when no agent is installed.

## 0.2.0 - 2026-12-30

### Added

- Lessons for all workspaces, beside the lessons of one workspace. A lesson can be moved from one to the other.
- The version on the Help button in the top bar and in the help centre.

### Changed

- Settings shows Lessons also when no workspace is open.

## 0.1.0 - 2026-12-29

- Everything before versions were counted. The Git history has the details.
