# Server tests

This suite uses Meteor's standard test mode and the `meteortesting:mocha` driver (pinned to 3.4.0 for this suite). It does not launch a browser or load the full application startup code. Server cases and shared fixtures live in `test/server/`; the runner and coverage tooling live in `test/tooling/`. The singular `test/` is intentional: Meteor skips directories named `tests/` during automatic test discovery. Test files are never imported by the application entry points. npm test-only packages are dev dependencies, and the Rspack test configuration is loaded only during Meteor server tests.

## Run locally

Install Meteor and use the release from `.meteor/release`. From the repository root:

```sh
meteor npm ci
meteor npm run test:server
```

The runner uses port 3100 on loopback and Meteor's local MongoDB in a fresh temporary directory. It refuses to run with `MONGO_URL` or `MONGO_OPLOG_URL` set and does not use a production database. Ensure port 3100 is free. The first run may download the Meteor test driver and dependencies.

Fixtures use synthetic users, projects, tasks and timecards in the test database, with scoped cleanup between cases. Calls through `ValidatedMethod._execute` exercise argument validation and server-side behavior without making DDP calls. A later suite can cover full-app and browser flows separately.

## Server API coverage

With Meteor installed and dependencies available:

```sh
meteor npm run test:server -- --coverage
```

The report covers JavaScript in `imports/api/*/server/` (including publications), the statistics method, and the REST routes and body parser in `server/`. Source files not loaded by the test suite count as zero. Test files, application startup and shared utilities, browser code, generated bundles, dependencies and extensions are not in this report. This is not a repository-wide percentage.

The console summary reports lines, branches, functions and statements. Browse the HTML report at `test/coverage/server/index.html`; JSON and LCOV reports are alongside it. The nested project/timecard report is a diagnostic subtotal, not the overall target.

To enforce a minimum on the **whole Server API report**, not the subtotal, set `TITRA_SERVER_API_MIN_LINES` (0–100). The command exits nonzero if the exact line ratio is below the minimum. The normal server command does not enforce a threshold.

## Continuous integration

The server workflow runs on pull requests into `master` and can also be started manually. It uses the repository's Meteor release, a clean npm install and a fresh local MongoDB. It fails below 90% line coverage for the entire server API scope above. Reports are available as a workflow artifact, including when tests pass but coverage falls short. The workflow does not release or deploy anything.
