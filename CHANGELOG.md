# Changelog

All notable changes to feedss are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.1] - 2026-12-02

### Fixed

- Keep the selected headline visible when opening the reading panel in a long feed.
- Link the Hacker News discussion headline to the original article.
- Build the Linux container binary for the architecture of each image.

### Changed

- Update Go to 1.27.4, SQLite and the feed parsing libraries, and the container base to Alpine 3.24.4.

## [1.3.0] - 2026-11-19

### Added

- Choose Small, Standard, or Full size for article images in Feed settings. Full size fits the available reading width and preserves image proportions.

### Fixed

- Article images have their own line and space before the following text.
- Group views honor each feed’s display mode and image size. Opening a Headline item keeps its preview free of article images.

## [1.2.0] - 2026-11-18

### Added

- Open articles and discussions in a reading panel to the right of the item list or below it. Choose the panel or a new tab in Settings.
- Resize the reading panel by dragging its divider or using the keyboard. The browser remembers the size for each layout.
- Read Hacker News comments and nested replies in the panel, with a link to the full discussion.
- View the running feedss version at the bottom of Settings.

### Fixed

- Item lists show favicons in individual feeds and library views. If the feed host has no icon, feedss tries the article's site.

## [1.1.8] - 2026-11-17

### Fixed

- Selecting an article in Headline mode no longer adds preview images from full feed content or the original page.
- Article images fit within 500 pixels wide and 340 pixels tall (224 pixels tall on mobile), preserving their proportions.

## [1.1.7] - 2026-11-12

### Fixed

- Article previews now include images available only in full feed content while retaining summary text.
- Entries that omit images can display the lead image from the original page. Expiring image links are resolved when the image is requested.
- Fixed intermittent image failures when several articles load at once.
- Article images resolve relative and lazy-loaded sources correctly and retry transient loading failures once.

## [1.1.6] - 2026-11-08

### Changed

- General status and error messages now appear as dismissible notifications that disappear after six seconds without shifting page content. Hovering or focusing a notification keeps it visible.

## [1.1.5] - 2026-10-23

### Changed

- Logged-in sessions now renew for seven days on each authenticated request, keeping active users signed in until seven days of inactivity.

## [1.1.4] - 2026-09-28

### Fixed

- Retrying a problem feed now updates subscription status without resetting the current article list or reading position.

## [1.1.3] - 2026-09-02

### Added

- Per-account restoration of the last selected subscription group after returning to the site or signing in again.

## [1.1.2] - 2026-09-01

### Added

- A built-in Docker health check, with explicit Docker Compose configuration and documentation.

## [1.1.1] - 2026-08-25

### Changed

- Updated Go to 1.27.0, refreshed all direct Go dependencies, and moved the production container to Alpine 3.24.1.
- Updated Playwright to 1.62.1 for browser-based UI testing.

## [1.1.0] - 2026-08-24

### Added

- Feed removal from the standard per-feed settings dialog, with confirmation before stored articles are deleted.
- Subscription organization controls for renaming and moving feeds and for renaming or removing empty groups.

## [1.0.0] - 2026-08-20

### Added

- Durable cross-client synchronization of read state, saved state, subscriptions, and unread counts using per-user SQLite revisions.

## [0.9.0] - 2026-08-19

### Added

- Administrator downloads of consistent, standalone SQLite backups created with `VACUUM INTO`.
- Feed discovery from ordinary website URLs, including a candidate picker when multiple RSS or Atom feeds are advertised.
- Global All unread and Recently read views alongside Saved articles, with persisted reading timestamps and pagination.
- `/` and `+` keyboard shortcuts for opening search and adding a feed.

## [0.8.0] - 2026-08-19

### Added

- Saved articles with per-article star controls, a dedicated Saved view, the `S` shortcut, and cleanup protection for saved rows.
- SQLite FTS5 search across article titles, summaries, and content, with relevance ranking and optional current-feed or current-group scope.
- A roadmap item for keeping read and saved state synchronized across open clients.

### Changed

- Reworked mobile navigation into an off-canvas subscription drawer and compact action menu so article content remains the focus.
- Moved search into an on-demand Library overlay on desktop and mobile instead of permanently occupying reader space.

### Fixed

- Keep failed sign-ins on the login form with a clear inline error while preserving the entered username.

## [0.7.0] - 2026-08-19

### Added

- SQLite-backed, opaque sessions with token hashing, expiry, logout revocation, and rotation after account or password changes.
- Conditional feed requests using persisted `ETag` and `Last-Modified` validators, bounded response sizes, and concurrent batch refreshes.
- Installable PWA metadata, icons, and a service worker with a static offline shell that does not cache private API responses or articles.
- A living project roadmap with a SQLite-first architecture principle.

## [0.6.1] - 2026-08-19

### Fixed

- Keep the startup banner and subsequent log messages on one output stream so Docker preserves their order.
- Prevent browsers from reusing an outdated application shell after a container upgrade.

## [0.6.0] - 2026-08-19

### Added

- First-run administrator creation with no default credentials, plus administrator-managed users with temporary passwords and mandatory password replacement.
- Self-service username and password changes protected by current-password verification.
- Persistent problem-feed reporting with retry, URL editing, and feed removal actions.
- A startup banner with version, runtime configuration, project, license, and readiness information.

### Changed

- Store new passwords with bcrypt and transparently upgrade legacy plaintext passwords after a successful login.
- Use compact decimal favicon counts such as `2.3k` for large unread totals.

### Fixed

- Visually center the white RSS artwork within the application icon.

## [0.5.1] - 2026-08-19

### Fixed

- Limit Mark all read to the current article-list snapshot so articles arriving in the background remain unread and appear at the top after the list reloads.

## [0.5.0] - 2026-08-18

### Added

- Automatic loading of older articles as the reader approaches the bottom of the page.
- An `R` shortcut that returns to the top, reloads the current source, and hides read articles.
- Live unread-count polling every 30 seconds while focused and every 15 minutes in the background, with an immediate check when focus returns.
- A confirmation dialog for the Mark all read button and `Shift+A` shortcut.

### Changed

- Article pagination now uses a stable chronological cursor so newly arriving articles cannot disrupt an in-progress reading session.
- Selecting a feed or group with unread articles now shows unread articles only; sources with no unread articles continue to show their history.
- Reselecting the current feed or group reloads it from the newest available article.

### Fixed

- Decode nested HTML entities and remove inline formatting tags from article titles.
- Keep read-state changes from shifting or skipping articles during pagination.
- Refresh sidebar and favicon unread counts without replacing the article list currently being read.

## [0.4.0] - 2026-08-17

### Added

- An unread-count favicon badge styled with the feedss icon color.
- The feedss icon in the application header.
- Cached source favicons beside article source names.
- Directly clickable article headlines.

### Changed

- Moved article source and publication time below the headline.
- Improved article spacing and the selected-article top inset.
- Removed the unread count from the browser title when it is already shown in the favicon.

### Fixed

- Made settings notifications dismissible.
- Use a feed's own favicon instead of the linked story's favicon for aggregator feeds.

## [0.3.0] - 2026-08-16

### Added

- Optional in-app notifications when a newer feedss release is available.
- Stable and prerelease notification channels.
- Documented versioned and `latest` GHCR image usage.

### Changed

- Updated the release workflow and Docker Compose documentation.

## [0.2.0] - 2026-08-16

### Added

- Cross-platform release archives for Windows, Linux, and macOS.
- Multi-architecture container images published to GitHub Container Registry.

### Changed

- Expanded release and self-hosting documentation.

## [0.1.0] - 2026-08-16

### Added

- Initial self-hosted RSS reader release.
- Feed groups, unread counts, OPML import and export, display modes, keyboard navigation, automatic refresh, and SQLite storage.

[Unreleased]: https://github.com/goosepod/feedss/compare/v1.3.1...HEAD
[1.3.1]: https://github.com/goosepod/feedss/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/goosepod/feedss/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/goosepod/feedss/compare/v1.1.8...v1.2.0
[1.1.8]: https://github.com/goosepod/feedss/compare/v1.1.7...v1.1.8
[1.1.7]: https://github.com/goosepod/feedss/compare/v1.1.6...v1.1.7
[1.1.6]: https://github.com/goosepod/feedss/compare/v1.1.5...v1.1.6
[1.1.5]: https://github.com/goosepod/feedss/compare/v1.1.4...v1.1.5
[1.1.4]: https://github.com/goosepod/feedss/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/goosepod/feedss/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/goosepod/feedss/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/goosepod/feedss/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/goosepod/feedss/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/goosepod/feedss/compare/v0.9.0...v1.0.0
[0.9.0]: https://github.com/goosepod/feedss/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/goosepod/feedss/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/goosepod/feedss/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/goosepod/feedss/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/goosepod/feedss/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/goosepod/feedss/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/goosepod/feedss/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/goosepod/feedss/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/goosepod/feedss/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/goosepod/feedss/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/goosepod/feedss/releases/tag/v0.1.0
