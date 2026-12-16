# iVDrive documentation

Documentation for using and running iVDrive.

## For users

- **Use iVDrive online** — Go to [ivdrive.eu](https://ivdrive.eu), register, add your Škoda Connect vehicle, and view your data. No setup required.
- **Self-hosting** — See [Self-hosting guide](self-hosting.md) if you want to run the stack yourself (Docker).

## For contributors and developers

| Document | Description |
|----------|-------------|
| [Architecture](ARCHITECTURE.md) | Components, data flow, the security model, repository layout, and how a change reaches production. |
| [Project overview](project_overview.md) | Technology stack and directory layout. |
| [Smart polling](design/smart-polling.md) | How the collector watches a vehicle without hammering the Škoda API ([interactive blueprint](design/smart-polling-blueprint.html)). |
| [Battery Passport](battery-passport.md) | The monthly SoH report: which figure it uses, the eligibility rules and reasons, tiers and overrides, and the Admin section. |
| [Logo and brand guide](brand/logo-and-brand-guide.md) | Logo usage and brand identity. |
| [Browser QA with Chrome DevTools MCP](development/chrome-devtools-qa-guide.md) | Setting up agent-driven browser testing against a local stack. |
| [Acknowledgements](THANK-YOU.md) | The projects and communities iVDrive builds on. |
| [Self-hosting guide](self-hosting.md) | Run iVDrive with Docker Compose on your own server or NAS. |
| [Contributing](../CONTRIBUTING.md) | How to set up your environment and submit code or docs. |
| [Changelog](../CHANGELOG.md) | Release history and notable changes. |
| [Roadmap](../ROADMAP.md) | Current focus and planned directions. |

## Support

- **Issues and ideas:** [GitHub Issues](https://github.com/m7xlab/iVDrive/issues)
- **Questions:** [GitHub Discussions](https://github.com/m7xlab/iVDrive/discussions)
