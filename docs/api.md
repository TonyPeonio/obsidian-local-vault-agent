# API for other plugins

Local Vault Agent exposes `app.plugins.plugins["local-vault-agent"].api`:

```ts
interface LocalVaultAgentApi {
  version: 1;
  /** Opens the chat with the note attached (as an @-mention) and the cursor ready for a question. */
  openChatAbout(path: string): Promise<void>;
  /** The server URL and chat model this plugin uses, for sharing one setup. `provider` (added in
      0.8.0) is "ollama" or "openai"; with "openai" the URL is an OpenAI-compatible /v1 base. */
  ollama(): { url: string; model: string; provider: "ollama" | "openai" };
  /** Optional (added in 0.12.0; check that it is there before calling). The passages of the
      vault that best match the query, best first, verbatim. `paths` narrows the search to those
      notes or folders ("Clients/B/", with a slash at the end, is the folder alone), `limit` is 1
      to 20 (default 6). Excluded folders are never returned. No chat model is loaded or asked. */
  searchPassages?(query: string, opts?: { paths?: string[]; limit?: number }): Promise<{ path: string; heading: string; text: string; score: number }[]>;
  /** Optional (added in 0.13.0). What this plugin does with the chat model now: `chat` while a
      turn the user started runs (a message, a slash command that uses the model, a quiz step),
      `background` while a scheduled job runs. */
  activity?(): { chat: boolean; background: boolean };
  /** Optional (added in 0.13.0). Calls back whenever activity() would return something
      different. Returns an unsubscribe function; every subscription is dropped on unload. */
  onActivity?(cb: () => void): () => void;
}
```

`searchPassages` ranks by meaning and words when the semantic index holds the vault. `score` is
then the passage's similarity to the query by meaning alone (a cosine), while the order also
counts the words, so the scores need not fall down the list: a passage with every word of the
query can come before one with a higher score. Do not sort or cut the result by `score`. It
searches by the words alone otherwise: without the index, while the index is still being built,
or while a reply or a job has the model (`score` is then the share of the query's words the
passage has, 0 to 1). A note the index lacks (the model server refused it, or it was written just
now) has only its words: among passages found by meaning it is there when it has every word of the
query, or at least two and more than any indexed passage found, or one that no indexed note has, and its
`score` is that share too. Small words (*can*, *got*) do not count for the last two, nor does a date of the
query for the last. With only such a word it stands behind the passages that match well by meaning, and has
the last place when these fill a list of two or more (the whole rule is in the guide, under *How it works*). The two scores are not comparable with each other. Like `/find`, it
returns passages found by meaning only when one is a close match, and an empty list when nothing
matches. `heading` is the heading the passage stands under, empty for the
text before the first heading. An empty `paths` list finds nothing.

It uses Lecture Companion's API (`app.plugins.plugins["lecture-companion"].api`, `version: 1`)
when present:

```ts
interface LectureCompanionApi {
  version: 1;
  courses(): string[];
  lectures(course?: string): { path: string; course: string; date: string; kind: "lecture" | "meeting"; sentence: string | null }[];
  transcript(path: string): Promise<{ start: number; text: string }[]>; // start in seconds
  transcribe(wav16kMono: ArrayBuffer): Promise<string>;
  ollama(): { url: string; model: string };
  /** Optional (Lecture Companion 0.8.0): whether the lecture note has a recording play() can open.
      Used for the timestamps that play and the time on a /said card. */
  hasRecording?(path: string): boolean;
  /** Optional (0.8.0): plays the note's recording from `seconds`; false when it could not. */
  play?(path: string, seconds: number): Promise<boolean>;
  /** Optional (0.8.0): words-only search of every transcript, no model. Used by /said. */
  search?(query: string, opts?: { course?: string; limit?: number }): Promise<{ path: string; course: string; date: string; start: number; text: string; score: number }[]>;
  /** Optional (0.8.0): what it does now. Scheduled jobs and background gists wait while
      `recording` or `summarizing` is true, 10 minutes at most. */
  activity?(): { recording: boolean; summarizing: boolean; background: boolean };
  /** Optional (0.8.0): calls back whenever activity() would return something different. Returns an unsubscribe function. */
  onActivity?(cb: () => void): () => void;
}
```

Check `version === 1` before use; a later version may change the shape. The optional methods are
checked one by one before each use: without them (Lecture Companion before 0.8.0) the timestamps
stay text, `/said` says that it needs a newer Lecture Companion, and nothing waits for it. Both
APIs are read on use, so enabling or disabling a plugin takes effect without a restart.
