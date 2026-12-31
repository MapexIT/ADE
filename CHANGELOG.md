# Changelog

What changed in ADE for the people who use it. Versions follow [semantic versioning](https://semver.org): the first
number changes when something you rely on stops working as before, the second with new features, the third with fixes
only. Before 1.0.0 a break raises the second number. `pnpm bump minor` (or `patch`, `major`) raises the version and
dates what is under Unreleased.

## Unreleased

## 0.4.0 - 2026-12-31

### Added

- Search in smart terminals finds commands by their text and by what they printed (Ctrl Shift F, or Search commands and output above the command blocks), with a preview of the matching lines. It also covers commands that still run, and output from before a restart.
- Settings: Keep what commands print, so search finds it. On by default, on this computer only, with known secrets masked.

### Changed

- Command history matches words in any order, and lists a command once with its earlier runs.

### Fixed

- Review next no longer names a session for a moment after it was landed or discarded.

## 0.3.0 - 2026-12-31

### Added

- Any folder can be a workspace. When it is not a Git repository yet, ADE asks first, says which files the first commit would hold, and leaves out files that may hold secrets.
- New folder: start a workspace in a folder that does not exist yet, on this computer or a remote one. A name that is taken is never overwritten; ADE offers a free one.

### Fixed

- In the narrowest window with a remote workspace open, every page tab fits the top bar again.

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
