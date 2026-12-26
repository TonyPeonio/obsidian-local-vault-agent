# Security

**Only the newest version gets fixes.** Obsidian offers it under *Settings → Community plugins → Check for updates*.

## Reporting a hole

Please do not open a public issue for it. On GitHub choose
[Security → Report a vulnerability](https://github.com/TonyPeonio/obsidian-local-vault-agent/security/advisories/new);
only the author sees that. If the button is not there, open an issue that says only that you found one, without how it
works, and you will be asked for the rest in private.

What counts, for example:

- an answer, or a note the model read, that makes the plugin load an address or run something
- a note that is changed without the diff you approved
- a folder you excluded, or a file outside the vault, that is read or named
- a request to anything but the model server you set

Say which version of the plugin and of Obsidian you use, the text that does it, and what happened. Send none of your
private notes: a made-up one that shows the same is better.

One person looks after this plugin in their spare time, so an answer can take some days. What was found and closed is
told in the [release notes](https://github.com/TonyPeonio/obsidian-local-vault-agent/releases).

What the plugin does with your notes and the network is in
[Privacy and network use](https://github.com/TonyPeonio/obsidian-local-vault-agent/blob/main/docs/privacy.md).
