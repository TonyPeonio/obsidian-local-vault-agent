/**
 * Other ways to write the short request of a quick answer, compared by scripts/bench-quick.ts. The
 * plugin sends the first ("base"); the others are made of it here, so that only a better one ever
 * gets into the plugin.
 */
import { OllamaClient, type ChatRequest, type ChatResponse } from "../src/ollama";
import { NOT_IN_PASSAGES } from "../src/quick";

interface Parts {
	system: string;
	passages: string;
	question: string;
}
export interface Variant {
	passages: number;
	write?(p: Parts): { system: string; user: string };
	/** The reply begins with the sentence it rests on; only what follows it is the answer. */
	quotes?: boolean;
}

const layout = (passages: string, question: string) => `Passages from my notes:\n\n${passages}\n\nQuestion: ${question}`;

/** Each passage begins with "--- [n] path"; the line before the first says that the best is first. */
export function bestLast(passages: string): string {
	const [head, ...rows] = passages.split(/\n(?=--- \[)/);
	return [head.replace("best first", "best last"), ...rows.reverse()].join("\n");
}

const QUOTE_RULES = [
	"- Begin your reply with QUOTE: and, word for word, the sentence or line of the passages that states what is asked. On the next line write ANSWER: and then your answer.",
	`- If no sentence states it, reply with exactly ${NOT_IN_PASSAGES} and nothing else, also when the passages say other things about the same person or thing. The rest of the notes is searched then.`,
].join("\n");
const quoting = ({ system, passages, question }: Parts) => {
	const lines = system.split("\n");
	const at = lines.findIndex((l) => l.startsWith("- If the passages do not answer"));
	if (at < 0) throw new Error("the line to replace is not in the instructions");
	lines[at] = QUOTE_RULES;
	return { system: lines.join("\n"), user: layout(passages, question) };
};

export const VARIANTS: Record<string, Variant> = {
	base: { passages: 4 },
	eight: { passages: 8 },
	last: { passages: 4, write: (p) => ({ system: p.system, user: layout(bestLast(p.passages), p.question) }) },
	twice: { passages: 4, write: (p) => ({ system: p.system, user: `Question: ${p.question.split("\n")[0]}\n\n${layout(p.passages, p.question)}` }) },
	quote: { passages: 4, write: quoting, quotes: true },
	quote8: { passages: 8, write: quoting, quotes: true },
};

const plain = (text: string) => text.toLowerCase().replace(/[*_`"'“”‘’[\]\s]/g, "");

/** Whether the quoted words stand in the passages; one shortened with dots, piece by piece. */
export function isQuoted(quote: string, passages: string): boolean {
	const pieces = quote.split(/…|\.\.\./).map((p) => plain(p).replace(/^[-–:.]+|[.,;:]+$/g, "")).filter(Boolean);
	const text = plain(passages);
	return pieces.length > 0 && pieces.every((p) => text.includes(p));
}

/** What the user would see of a reply that begins with its quote. */
export function answerOf(reply: string, passages: string): { answer: string; quote: string | null } {
	const m = /^[\s*]*QUOTE:?\**:?([\s\S]*?)\n?[\s*]*ANSWER:?\**:?\s*([\s\S]*)$/i.exec(reply);
	if (!m) return { answer: reply, quote: null };
	const quote = m[1].trim();
	return { answer: isQuoted(quote, passages) ? m[2].trim() : NOT_IN_PASSAGES, quote };
}

/** A client that rewrites the short request, and hands back of the reply what the user would see. */
export class VariantClient extends OllamaClient {
	/** The last reply to a short request as the model wrote it. */
	raw = "";

	constructor(url: () => string, private readonly variant: Variant) {
		super(url);
	}

	override async chat(req: ChatRequest): Promise<ChatResponse> {
		const system = req.messages[0]?.content ?? "";
		const user = req.messages[req.messages.length - 1];
		const parts = /^Passages from my notes:\n\n([\s\S]*)\n\nQuestion: ([\s\S]*)$/.exec(user?.content ?? "");
		if (req.tools?.length || !parts) return super.chat(req);
		const [, passages, question] = parts;
		const written = this.variant.write?.({ system, passages, question });
		const messages = written ? [{ ...req.messages[0], content: written.system }, ...req.messages.slice(1, -1), { ...user, content: written.user }] : req.messages;
		if (!this.variant.quotes) {
			const reply = await super.chat({ ...req, messages });
			this.raw = reply.message.content;
			return reply;
		}
		let soFar = "";
		let shown = 0;
		const show = (text: string) => {
			if (text.length > shown) req.onDelta?.({ content: text.slice(shown) });
			shown = Math.max(shown, text.length);
		};
		const reply = await super.chat({
			...req,
			messages,
			onDelta: (d) => {
				soFar += d.content ?? "";
				// Nothing is shown before the answer begins, as the plugin would do it.
				if (/ANSWER:?\**:?\s*\S/i.test(soFar)) show(answerOf(soFar, passages).answer);
			},
		});
		this.raw = reply.message.content;
		const { answer } = answerOf(this.raw, passages);
		show(answer);
		return { ...reply, message: { ...reply.message, content: answer } };
	}
}
