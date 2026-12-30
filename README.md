# ![titra logo](public/favicons/favicon-32x32.png) titra

**Open-source project time tracking for freelancers and small teams.**
Start a timer for a client call, fill in hours you forgot to track, and have a report ready when it’s time to bill.

**[▶ Try the demo](https://app.titra.io/try)** (no account needed) · [Install with Docker Compose](https://wiki.titra.io/books/deployment/page/docker-guide) · [REST API reference](https://titraio.github.io/titra/)

[![Latest release](https://img.shields.io/github/v/release/titraio/titra.svg)](https://github.com/titraio/titra/releases) [![Docker Hub](https://img.shields.io/badge/Docker%20Hub-titraio%2Ftitra-blue)](https://hub.docker.com/r/titraio/titra) [![Server API line coverage](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Ftitraio%2Ftitra%2Fcoverage-data%2Fserver-api-coverage-badge.json&query=%24.message&label=Server%20API%20coverage&color=brightgreen)](https://github.com/titraio/titra/releases/latest)

## ⏱️ From timer to project report

![Demo: recording time for a project and task in titra](https://github.com/titraio/titra/assets/11456790/c22d850e-d9de-4452-b9e0-a029d35acd89)

[Open the animated demo GIF](https://github.com/titraio/titra/assets/11456790/c22d850e-d9de-4452-b9e0-a029d35acd89)

- **Log the work.** Run a timer or enter hours manually against a project and task.
- **See where the hours went.** Filter reports by project, customer, team member or date range. Separate billable from non-billable time.
- **Send the numbers.** Export to CSV or Excel, or share a customer dashboard with optional password protection.

## 🔌 REST API and integrations

- **Bring project hours into your own tools.** Use the [REST API](https://titraio.github.io/titra/) to create and retrieve time entries, start and stop timers, or work with projects and tasks from scripts.
- **Keep planning in Wekan.** [Connect a Wekan board to a titra project](https://wiki.titra.io/books/deployment/page/wekan-integration) and pick a card when you log time.

## 🐳 Self-host with Docker Compose

The [Docker Compose guide](https://wiki.titra.io/books/deployment/page/docker-guide) gets titra running with MongoDB and persistent storage. The official [`titraio/titra` image](https://hub.docker.com/r/titraio/titra) is available for AMD64 and ARM64.

Already self-hosting titra? Use the [Docker update guide](https://wiki.titra.io/books/deployment/page/update-an-existing-titra-instance-docker) to update your existing instance.

## 📚 Documentation and community

- [Project website](https://titra.io/) · [User guide](https://wiki.titra.io/books/how-to-use-titra) · [German user guide](https://wiki.titra.io/books/titra-verwenden-deutsch)
- [GitHub Discussions](https://github.com/titraio/titra/discussions) for questions and ideas · [GitHub Issues](https://github.com/titraio/titra/issues) for bug reports
- Licensed under the [GNU Affero General Public License v3](LICENSE).

Built with ❤️ in 🇦🇹
