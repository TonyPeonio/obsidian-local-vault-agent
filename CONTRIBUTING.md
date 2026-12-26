# Contributing

Reports and ideas help most: run the command **Report a problem** in Obsidian, or open an
[issue](https://github.com/TonyPeonio/obsidian-local-vault-agent/issues/new). For a security hole see
[SECURITY.md](SECURITY.md).

To change the code:

```
npm install
npm test
npm run build
```

Read [AGENTS.md](AGENTS.md) first, whether you are a person or an AI model: it says where things are, which rules hold and
which test guards each of them. [docs/development.md](docs/development.md) goes deeper.

- A change comes with a test that fails without it, and with the sentence in `docs/` that tells of it.
- Never loosen a test to make it pass. If its expectation is wrong, say in the pull request why.
- For anything larger than a repair, open an issue first, so that nobody builds what does not fit.
