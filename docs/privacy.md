# Privacy and network use

This plugin makes HTTP requests only to the model server URL you configure (default
`http://localhost:11434`), with one exception: while the setup checklist is open and that server
does not answer, it asks the usual addresses of Ollama, LM Studio, Jan and llama.cpp **on this
computer** (ports 11434, 1234, 1337 and 8080) for their list of models, to offer the one you
already have. *Report a problem*, the feedback question and *How to do that* in the setup checklist open a GitHub page in
your browser when you click them; the plugin itself sends nothing there. It sends your prompts and the contents of notes the agent reads to
that server. It contacts nothing outside those addresses and collects no telemetry. (Ollama itself can
download models, when you press a download button, and offers models whose name ends in `cloud` that
run on its servers; the plugin never picks one of those and marks them in the list.) When you set
the address of another computer, your questions and what the agent reads go to it through your network,
unencrypted when the address begins with `http://`, and everybody in that network can use the server too: see
[Ollama from a different machine or on mobile](models.md#ollama-from-a-different-machine-or-on-mobile).

What a reply shows loads nothing and runs nothing. A page you clipped into your vault could contain
text that tells the model to put a picture into its answer, with something from your notes in the
picture's address; Obsidian would fetch that address the moment the answer is drawn. So a picture,
frame or style from the internet in a reply becomes a plain link, is shown as text or is taken out,
in a formula or a Mermaid drawing as well, and code that another plugin would run (`dataviewjs`,
`plantuml`, inline code that starts with `=`, commands between `<%` and `%>`, …) is shown as text.
A note is not shown inside a reply but linked, because what is in it was not checked. Pictures in
your vault are shown, and code in a reply stays as it was written. The reply is looked at twice,
first its text and then the finished page, before anything in it can load. This holds for the chat; a note the model writes for you is
shown as a diff first, and read it as you would any text you did not write: once it is in your
vault, Obsidian draws it like every other note.

To recommend a model, the setup checklist reads the name of the graphics chip and the amount of
memory of this computer. Both go into the plugin's log, which is kept in memory only; a problem
report you write can contain that line, and shows you all of its text before anything is sent.

What it touches in your vault, and why:

- **Lists all notes** (`vault.getMarkdownFiles`) to search, index and let the agent browse. Folders in
  *Excluded folders* are skipped.
- **Reads notes** the agent chooses to open, and **writes** only after you approve a diff.
- **Writes to the clipboard** only when you copy something (a reply, the conversation, a selection, a
  problem report), or open a report on GitHub that is too long for a link; a notice then says so. It
  never reads the clipboard by itself; a picture you paste comes with the paste.
- **Uses the microphone** only while the mic button is on (it exists only with Lecture Companion).
  The recording goes to Lecture Companion's `transcribe`, which sends it to the whisper server
  configured there; this plugin sends it nowhere else and keeps no copy.
- **Reads a picture** when you paste or drop it into a message, and the images a note embeds only when the
  agent calls `read_image`. **Reads a PDF or text file** when you pick it with `@`, when you ask about "this
  paper" while it is open, or when the agent calls `read_file`. They go to the same server as your
  questions. The agent is told the path of the note or file you have open.
- Stores the search index, the chat, what you typed into the message box and did not send yet
  (`draft.txt`, gone when you send or delete it), the chats you left with *New chat* (`chats/`; as many as
  *Settings → Past chats to keep* says, and you can delete them), the change history (`history.json`, with the text each change
  replaced), queued scheduled changes (`pending.json`) and image readings (`image-cache.json`) in
  the plugin's own folder inside your vault's config directory. Should the settings, the chat, the change history,
  the queued changes or what `/garden` learned be damaged, a copy of the file (`…-unreadable.json`) stays there until you delete it.
  Whether this device uses the search index is kept by Obsidian on the device, outside the vault.

Releases are built by GitHub Actions from the committed lockfile and carry
[artifact attestations](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds),
so you can verify a release's `main.js` came from this repository's source.
