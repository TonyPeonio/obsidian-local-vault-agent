/**
 * A clock for tests of speed: call it, and then what it gives back for the milliseconds since. While the computer has
 * other things to do a test stands still now and then, for seconds even, so of a longer time only what this process
 * worked counts. (That is told in steps of a sixtieth of a second, too coarse for a short one.)
 */
export function stopwatch(): () => number {
	const [from, worked] = [performance.now(), process.cpuUsage()];
	return () => {
		const ms = performance.now() - from;
		if (ms < 100) return ms;
		const { user, system } = process.cpuUsage(worked);
		return Math.min(ms, (user + system) / 1000 + 16);
	};
}
