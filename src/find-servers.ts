import { modelIds, type Provider } from "./openai";

/**
 * When the configured model server does not answer, the setup checklist looks whether another one is
 * running on this computer: people who already use LM Studio or Jan were told that Ollama is not
 * reachable, and nothing else. Only addresses of this computer are asked, only for their list of
 * models, and only while the checklist is open. Pure except for the request it is given.
 */

export interface KnownServer {
	name: string;
	provider: Provider;
	/** What goes into the settings: Ollama's address, or the OpenAI-style base ending in /v1. */
	url: string;
}

export interface FoundServer extends KnownServer {
	models: string[];
}

export const KNOWN_SERVERS: readonly KnownServer[] = [
	{ name: "Ollama", provider: "ollama", url: "http://localhost:11434" },
	{ name: "LM Studio", provider: "openai", url: "http://localhost:1234/v1" },
	{ name: "Jan", provider: "openai", url: "http://localhost:1337/v1" },
	{ name: "llama.cpp", provider: "openai", url: "http://localhost:8080/v1" },
];

/** How long one address gets to answer. A server on this computer answers in a few milliseconds. */
export const PROBE_MS = 1500;

export type Probe = (url: string) => Promise<{ status: number; text: string }>;

const comparable = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase().replace("//127.0.0.1", "//localhost");

/** The models an answer lists, or null when it is not a model server's: other programs use these ports too. */
export function readModelList(provider: Provider, status: number, text: string): string[] | null {
	if (status !== 200) return null;
	try {
		const json = JSON.parse(text) as Record<string, unknown> | null;
		if (!json || typeof json !== "object") return null;
		if (provider === "openai") return Array.isArray(json.data) ? modelIds(json) : null;
		if (!Array.isArray(json.models)) return null;
		return (json.models as ({ name?: unknown } | null)[]).map((m) => m?.name).filter((n): n is string => typeof n === "string");
	} catch {
		return null;
	}
}

/**
 * The other model servers running on this computer, in the order of `KNOWN_SERVERS`; `configured`
 * (which has just failed to answer) is not asked again. Never throws.
 */
export async function findServers(probe: Probe, configured: string, timeoutMs = PROBE_MS): Promise<FoundServer[]> {
	const ask = async (s: KnownServer): Promise<FoundServer | null> => {
		let timer = 0;
		try {
			const late = new Promise<null>((resolve) => {
				timer = window.setTimeout(() => resolve(null), timeoutMs);
			});
			const answer = await Promise.race([probe(s.provider === "ollama" ? `${s.url}/api/tags` : `${s.url}/models`), late]);
			const models = answer && readModelList(s.provider, answer.status, answer.text);
			return models ? { ...s, models } : null;
		} catch {
			return null; // nothing listens there
		} finally {
			window.clearTimeout(timer);
		}
	};
	const others = KNOWN_SERVERS.filter((s) => comparable(s.url) !== comparable(configured));
	return (await Promise.all(others.map(ask))).filter((s): s is FoundServer => s !== null);
}
