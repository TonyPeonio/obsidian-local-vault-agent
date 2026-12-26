# Models and servers

## Getting started

1. Install [Ollama](https://ollama.com) and start it. Ollama is a free program that runs AI
   models on your own computer; the plugin sends its requests to it. (Another local server
   works too, see [Other local servers](#other-local-servers).) Which models to use, and how
   much graphics memory they want, is under [Requirements](#requirements); the checklist of
   the next step can download them for you.
2. Open the chat (robot icon in the ribbon). The first time, a **setup checklist** opens. It
   looks at the graphics card and the memory of this computer to recommend a model (see
   [Which model it recommends](#which-model-it-recommends)), checks that the server is reachable,
   that there is a chat model that can call tools, an embedding model and an index, and has one
   button for all that is missing, *Set everything up*, with the size of the download on it.
   Each step also has its own button, and a model you already have that can do the job is offered
   beside the download. The download shows how far it is and can be cancelled; what has arrived is
   kept, and the next try goes on from there. You can close the checklist meanwhile: a notice
   says when the model is ready. It is also the command **Setup checklist**.
3. Click **Try it on sample notes**: it creates a small folder (`Local Vault Agent sample`, five
   linked notes: a project with a decision in it, a person, a lecture with a timestamped
   transcript, a daily note) and shows three questions to click. You get a cited answer about
   notes you can read in a minute, before pointing it at your own. Delete the folder whenever you
   like.

## Which model it recommends

The checklist asks the browser engine inside Obsidian which graphics chip draws its windows, and
the system how much memory it has. The plugin sends this nowhere (a problem report you write can
have it in its log lines, which you see first). From the name of a known
card it takes the card's memory:

| Seen on this computer | Recommended | Download |
|---|---|---:|
| A card with 24 GB or more, or an Apple chip with 48 GB of memory or more | `qwen3.5:35b-a3b` | 22 GB |
| A card with 12 to 20 GB, or an Apple chip with 24 GB or more | `qwen3.5:9b` | 6.6 GB |
| A card with 8 to 11 GB, or an Apple chip with 16 GB | `qwen3.5:4b` | 3.3 GB |
| No graphics card of its own, or a smaller one | `qwen3.5:4b`, slowly | 3.3 GB |
| Nothing it knows | `qwen3.5:4b`, and it says that it does not know | 3.3 GB |

*Slowly* means minutes at first. On test machines without a graphics card, the first words of the
whole assistant, which summaries, lists and changes need, came after 4 to 7 minutes when the model
had just been loaded; an answer from the passages found began after 21 to 34 seconds. The checklist
says so too when everything is there. More under *If it feels slow* in [Settings](settings.md).

On a computer without a graphics card of its own the model shares the memory with everything else.
With less than 12 GB of it the checklist offers *Set up for a slow machine* at once, with the memory
as the reason: a smaller context window and less to read. (12 GB is a rule of thumb; how much memory
the model needs with each window was not measured.) When a message fails because the model does not
fit, the chat says so under the server's own words, and *Use a smaller window and ask again* does the
same set-up and sends the question once more. With the window at 16384 already, what is left is
closing other programs or a smaller model.

It can be wrong, and the list beside it changes it with one click: a laptop with two graphics
chips may draw Obsidian on the slower one, a card sold with two memory sizes counts as the smaller,
and the table of cards is from their specifications, not from measurements. When the server is
another machine, this computer's card says nothing about it, and the checklist says that instead of
guessing. Until 0.13.0 nearly everybody was recommended the 9B model, because the memory figure it
went by never exceeds 8 GB.

A model whose name ends in `cloud` runs on Ollama's servers and not on your computer. The plugin
never recommends or picks one, and the model list says so beside its name.

## Requirements

1. [Ollama](https://ollama.com) installed and running.
2. A chat model that supports **tool calling**. Recommended, by GPU size (an `ollama pull …`
   line is typed in a terminal; the setup checklist can do the download instead):
   - 12 GB VRAM (e.g. RTX 3060/4070/5070): `ollama pull qwen3.5:9b` (default; the model the
     [benchmark](benchmarks.md) is measured on). The older `qwen3:14b` scored much lower.
   - 8 GB VRAM: `ollama pull qwen3.5:4b` (189 of 190 benchmark checks in the median of three
     runs of 0.9.0, range 187 to 190; see [Benchmarks](benchmarks.md), which also says what it
     does with instructions planted in a page)
   - 24 GB VRAM: `ollama pull qwen3.5:35b-a3b`. On a 12 GB card it spills into system RAM and
     was both slower and less accurate than the 9B; stay with the 9B there.
3. An embedding model for semantic search: `ollama pull nomic-embed-text` (274 MB).

The plugin checks all of this for you: the **setup checklist** (first open of the chat, or the
command), and **Settings → Local Vault Agent → Test connection and speed**.

## Other local servers

When Ollama does not answer, the setup checklist looks for LM Studio, Jan and llama.cpp on this
computer, at the addresses below, and offers *Use LM Studio* (or the one it found): one click sets
the address, the provider and a chat model that server has. It asks only addresses of this
computer, only for their list of models, and only while the checklist is open.

*Settings → Provider → OpenAI-compatible* talks to any local server with the OpenAI API:
`/v1/chat/completions` (streamed, with tool calls), `/v1/embeddings` and `/v1/models`.

| Server | Server URL |
|---|---|
| LM Studio (enable the local server) | `http://localhost:1234/v1` |
| llama.cpp `llama-server` (start it with `--jinja` for tool calls) | `http://localhost:8080/v1` |
| Jan | `http://localhost:1337/v1` |
| vLLM (`--enable-auto-tool-choice --tool-call-parser hermes` for Qwen) | `http://localhost:8000/v1` |

Pick a chat model that supports tool calling and load an embedding model in the same server (set
its id as the *Embedding model*), or turn semantic search off. An API key can be set if your
server asks for one; it is stored in the plugin's settings, sent only to that server, and never
included in a problem report. Ollama stays the default and is what the benchmark measures: with
other servers the speed test, model download and the automatic vision check are not available
(set a *Vision model* by hand), and tool calling is only as good as the server's chat template.

**Load the model with a context window of 16384 tokens or more.** Ollama is told a context size
with every request; these servers have the size the model was loaded with, and LM Studio's
default is 4096. A prompt longer than the window loses its start, which is the plugin's
instructions, and the server reports no error. So the plugin asks the server how large its
window is (llama.cpp's server and LM Studio say; it asks once per server and model, and again
when the model is warmed) and works within the smaller of that and the *Context window* setting.
When its instructions and tool list do not fit, your message ends at once with the server's
size, the least the plugin needs, and what to do: in LM Studio, the context length slider when
loading the model; with llama.cpp, `-c 16384` or more. *Settings → Context window* shows the
size the server reported. With a server that does not report one, the plugin assumes the
setting, so load the model with at least that much.

What was run against a real server: llama.cpp's `llama-server` only (the one that ships with
Ollama, which found no usable GPU and ran on the CPU) with `qwen3.5:4b`, three benchmark
scenarios through this path, one run each way: 18 of 18 checks with a 32768 window, and the
message above instead of an answer with a 4096 window. LM Studio, Jan and vLLM were never run;
reading LM Studio's window follows its documentation. Beyond that this path is covered by unit
tests against the wire format; if a server misbehaves, use *Report a problem*.

## Ollama from a different machine or on mobile

Set the Ollama URL to a LAN address (e.g. `http://192.168.1.10:11434`) and start Ollama with
`OLLAMA_HOST=0.0.0.0`. Modern Ollama already allows requests from Obsidian (`app://*`); if you
see a CORS/network error, set `OLLAMA_ORIGINS=app://obsidian.md*` on the Ollama server.
