# Privacy and network use

This plugin makes HTTP requests only to the model server URL you configure (default
`http://localhost:11434`), with one exception: while the setup checklist is open and that server
does not answer, it asks the usual addresses of Ollama, LM Studio, Jan and llama.cpp **on this
computer** (ports 11434, 1234, 1337 and 8080) for their list of models, to offer the one you
already have. *Report a problem* and the feedback question open a GitHub page in
your browser when you click them; the plugin itself sends nothing there. It sends your prompts and the contents of notes the agent reads to
that server. It contacts nothing outside those addresses and collects no telemetry. (Ollama itself can
download models, when you press a download button, and offers models whose name ends in `cloud` that
run on its servers; the plugin never picks one of those and marks them in the list.)

To recommend a model, the setup checklist reads the name of the graphics chip and the amount of
memory of this computer. Both go into the plugin's log, which is kept in memory only; a problem
report you write can contain that line, and shows you all of its text before anything is sent.

What it touches in your vault, and why:

- **Lists all notes** (`vault.getMarkdownFiles`) to search, index and let the agent browse. Folders in
  *Excluded folders* are skipped.
- **Reads notes** the agent chooses to open, and **writes** only after you approve a diff.
- **Writes to the clipboard** only when you click *Copy* on a reply. It never reads the clipboard.
- **Uses the microphone** only while the mic button is on (it exists only with Lecture Companion).
  The recording goes to Lecture Companion's `transcribe`, which sends it to the whisper server
  configured there; this plugin sends it nowhere else and keeps no copy.
- **Reads images** a note embeds, and PDFs, only when the agent calls `read_image`; they go to the
  same Ollama server.
- Stores the search index, the chat, the chats you left with *New chat* (`chats/`; as many as
  *Settings → Past chats to keep* says, and you can delete them), the change history (`history.json`, with the text each change
  replaced), queued scheduled changes (`pending.json`) and image readings (`image-cache.json`) in
  the plugin's own folder inside your vault's config directory.

Releases are built by GitHub Actions from the committed lockfile and carry
[artifact attestations](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds),
so you can verify a release's `main.js` came from this repository's source.
