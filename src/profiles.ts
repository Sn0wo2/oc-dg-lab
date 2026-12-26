import type { Plugin } from "@opencode/plugin"
import { COYOTE_WAVEFORMS } from "dglab-kit"
import { z } from "zod"
const primary = {
	"session.execution.started": "start",
	"session.execution.succeeded": "success",
	"session.execution.failed": "failure",
	"permission.asked": "permission",
	"form.created": "question",
} as const
const extra = {
	"session.execution.interrupted": "interrupted",
	"session.retry.scheduled": "retry",
	"session.tool.failed": "toolFailure",
	"session.shell.ended": "shellEnd",
	"session.compaction.ended": "compacted",
	"session.compaction.failed": "compactFailure",
	"permission.replied": "permissionReply",
	"session.created": "created",
} as const
export const triggers = { ...primary, ...extra }
const builtin = {
	success: "Task completed",
	failure: "Task failed",
	permission: "Approval requested",
	question: "Answer requested",
	start: "Task started",
	interrupted: "Task interrupted",
	retry: "Retry scheduled",
	toolFailure: "Tool failed",
	shellEnd: "Shell command ended",
	compacted: "Context compacted",
	compactFailure: "Compaction failed",
	permissionReply: "Approval answered",
	created: "Session created",
}
const toolLabels: Record<string, string> = {
	write: "Write file",
	edit: "Edit file",
	patch: "Apply patch",
	apply_patch: "Apply patch",
	read: "Read file",
	glob: "Find files",
	grep: "Search content",
	shell: "Run command",
	skill: "Load skill",
	subagent: "Subtask",
	question: "Ask question",
	websearch: "Search web",
	todowrite: "Update tasks",
	execute: "Execute code",
}
export const main = Object.values(primary)
export const more: string[] = Object.values(extra)
export const waves = Object.entries(COYOTE_WAVEFORMS).map(([id, wave]) => ({
	...wave,
	id,
	label: {
		...wave.label,
		en: id === "EXTRUSTION" ? "Extrusion" : id === "GRADUALRUB" ? "Gradual Rub" : wave.label.en,
	},
}))
export const intervals = [0, 5, 10, 15, 30, 60, 120, 300, 600]
export const durations = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]
const preset = z.enum(["off", "short", "long"])
export const options = {
	channel: z.enum(["A", "B"]),
	cooldown: z.enum(["5", "15", "30", "60"]),
}
const config = z.object({
	channel: options.channel.catch("A"),
	cooldown: z.coerce.string().pipe(options.cooldown).catch("15"),
	success: preset.catch("short"),
	failure: preset.catch("long"),
	permission: preset.catch("short"),
	question: preset.catch("short"),
	start: preset.catch("off"),
})
const feedback = z.object({
	intensity: z.int().nonnegative().default(0),
	wave: z.string().default(""),
	paused: z.boolean().default(false),
	interval: z.int().min(0).max(600).default(0),
})
const activity = z.object({
	history: z.array(z.string()).max(20).catch([]),
	diagnostics: z.string().catch(""),
	slot: z.string().catch(""),
	times: z.record(z.string(), z.number()).catch({}),
})
export async function loadProfiles(ctx: Plugin.Context) {
	const [settings, stored, saved, state] = await Promise.all([
		ctx.storage.get("settings").then((value) => config.parse(value ?? {})),
		ctx.storage.get("durations").then((value) => z.record(z.string(), z.number()).catch({}).parse(value)),
		ctx.storage.get("feedback").then((value) => z.record(z.string(), feedback).catch({}).parse(value)),
		ctx.storage.get("activity").then((value) => activity.parse(value ?? {})),
	])
	const names: Record<string, string> = { ...builtin }
	const toolName = (id: string) => (Object.hasOwn(toolLabels, id) ? `${toolLabels[id]} (${id})` : id)
	for (const key of Object.keys(saved)) if (key.startsWith("tool:")) names[key] = toolName(key.slice(5))
	const long = new Set<string>(main.filter((key) => settings[key] === "long"))
	const profileFor = (name: string) => {
		const duration = stored[name]
		const { wave, ...profile } = saved[name] ?? feedback.parse({})
		return {
			...profile,
			duration: duration && durations.includes(duration) ? duration : long.has(name) ? 400 : 200,
			wave: waves.find((w) => w.label.cn === wave),
		}
	}

	const storage = {
		activity: state,
		feedback: saved,
		durations: stored,
		get settings() {
			return { ...settings, cooldown: Number(settings.cooldown) }
		},
	}
	const profiles = {
		settings,
		stored,
		saved,
		state,
		names,
		toolName,
		profileFor,
		notice: "",
		writes: Promise.resolve(),
		persist: (key: keyof typeof storage) => {
			const snapshot = structuredClone(storage[key])
			profiles.writes = profiles.writes
				.then(() => ctx.storage.set(key, snapshot))
				.catch(() => {
					profiles.notice =
						key === "activity" ? "Could not save feedback history." : "Could not save settings."
				})
			return profiles.writes
		},
	}
	return profiles
}
