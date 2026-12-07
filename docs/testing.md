# Server tests

This suite uses Meteor's standard test mode and the `meteortesting:mocha` driver (pinned to 3.4.0 for this suite). It does not launch a browser or load the full application startup code. Tests live next to the server methods and import the collections and functions they exercise.

## Run locally

Install Meteor and use the release from `.meteor/release`. From the repository root:

```sh
meteor npm ci
meteor npm run test:server
```

The runner uses port 3100 on loopback and Meteor's local MongoDB in a fresh temporary directory. It refuses to run with `MONGO_URL` or `MONGO_OPLOG_URL` set and does not use a production database. Ensure port 3100 is free. The first run may download the Meteor test driver and dependencies.

Fixtures use synthetic users, projects, tasks and timecards in the test database, with scoped cleanup between cases. Calls through `ValidatedMethod._execute` exercise argument validation and server-side behavior without making DDP calls. A later suite can cover full-app and browser flows separately.
