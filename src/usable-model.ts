import type { ModelInfo } from "./ollama";

/**
 * What an installed model can be used for, as far as the server says. The model picker, the setup
 * checklist and the speed test ask here, so that none of them offers a model another one refuses.
 */

/** Models that are probably embedding models (by capability, else by name). */
export function isEmbedding(m: ModelInfo): boolean {
	return m.capabilities ? m.capabilities.includes("embedding") && !m.capabilities.includes("completion") : /embed|bge|e5-|gte-|minilm/i.test(m.name);
}

/** Models that can call tools (by capability when the server says, else every non-embedding model). */
function canCallTools(m: ModelInfo): boolean {
	return m.capabilities ? m.capabilities.includes("tools") : !isEmbedding(m);
}

/** Why the agent cannot use an installed model, or null when it can (as far as the server says). */
export function unusableReason(model: ModelInfo): string | null {
	// An empty list is a server that could not tell (a model file it cannot inspect), not a model that
	// can do nothing: it is judged by its name, as when no list is sent. Hiding a model that works is
	// worse than listing one that does not.
	const m = model.capabilities?.length ? model : { ...model, capabilities: undefined };
	if (isEmbedding(m)) return "embedding model";
	if (!canCallTools(m)) return "cannot call tools";
	return null;
}
