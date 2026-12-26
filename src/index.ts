import { Plugin } from "@opencode/plugin"

import { createDevice } from "./device.ts"
import { createMenu } from "./menu.ts"
import { triggers } from "./profiles.ts"
import { DG } from "./rpc.ts"
export default Plugin.define({
	id: "oc-dg-lab",
	async setup(ctx) {
		const runtime = await createDevice(ctx)
		const { profiles, live, controller, stop, trigger } = runtime
		const { saved } = profiles
		const menu = createMenu(ctx, runtime)
		const seen = new Set<string>()
		const pending = new Map<
			string,
			{
				sessionID: string
				choices: string[]
				prompt: string
				revision: number
			}
		>()
		async function run(sessionID: string, input: string, intensity?: number, confirmed = false) {
			const { title, choices, maximum, prompt, revision, pairing, labels } = await menu(
				sessionID,
				input,
				intensity,
				confirmed,
			)
			const id = `frm_${crypto.randomUUID()}`
			const field = maximum
				? {
						type: "integer" as const,
						key: "intensity",
						title,
						minimum: 0,
						maximum,
						required: true,
					}
				: {
						type: "string" as const,
						key: "choice",
						title,
						required: true,
						options: choices.map((value) => ({
							label: labels[value] ?? value,
							value,
						})),
					}
			pending.set(id, { sessionID, choices, prompt, revision })
			try {
				await ctx.session.form.create({
					sessionID,
					id,
					title: "DG-LAB",
					fields: pairing
						? [
								field,
								{
									type: "external",
									key: "pair",
									title: "Open DG-LAB pairing link",
									url: pairing,
								},
							]
						: [field],
				})
			} catch (error) {
				pending.delete(id)
				throw error
			}
		}

		const rpc = await ctx.rpc.register(DG, {
			stop,
			async menu({ sessionID, input, intensity, revision: expected }) {
				if (input === "stop") return menu(sessionID, input)
				if (intensity !== undefined && expected === live.revision) await ctx.session.get({ sessionID })
				if ((expected !== undefined || intensity !== undefined) && expected !== live.revision)
					return menu(sessionID, "status")
				return menu(sessionID, input, intensity, expected === live.revision)
			},
		})
		const toolHook = await ctx.tool.hook("execute.after", ({ tool, status }) => {
			if (!live.active || status !== "completed") return
			const key = `tool:${tool}`
			if (!saved[key]?.intensity || saved[key].paused) return
			try {
				trigger(key)
			} catch {
				profiles.notice = "Tool feedback failed. Feedback stopped."
				void stop()
			}
		})
		const registration = await ctx.command.transform((editor) => {
			editor.add({
				name: "dg",
				description: "DG-LAB · Pairing, devices and feedback",
				execute: ({ sessionID, prompt }) => run(sessionID, prompt.text.trim().replace(/^\/dg(?:\s+|$)/, "")),
			})
		})
		await ctx.command.reload()
		void (async () => {
			for await (const event of ctx.event.subscribe({
				types: [
					"form.replied",
					"form.cancelled",
					"session.deleted",
					...(Object.keys(triggers) as (keyof typeof triggers)[]),
				],
				signal: controller.signal,
			})) {
				if (event.type === "form.replied" || event.type === "form.cancelled") {
					const item = pending.get(event.data.id)
					if (!item || item.sessionID !== event.data.sessionID) continue
					pending.delete(event.data.id)
					if (event.type === "form.cancelled") continue
					if (!item.choices.length) {
						const intensity = event.data.answer["intensity"]
						if (item.revision === live.revision && typeof intensity === "number")
							void run(item.sessionID, item.prompt, intensity).catch(console.error)
						continue
					}
					const action = event.data.answer["choice"]
					if (typeof action === "string" && action !== "close" && item.choices.includes(action))
						void run(
							item.sessionID,
							item.revision === live.revision || action === "stop" ? action : "status",
							undefined,
							true,
						).catch(console.error)
					continue
				}
				if (event.type === "session.deleted") {
					for (const [id, item] of pending) if (item.sessionID === event.data.sessionID) pending.delete(id)
					continue
				}
				if (!live.active || live.busy || seen.has(event.id)) continue
				if (event.type === "form.created" && pending.has(event.data.form.id)) continue
				seen.add(event.id)
				if (seen.size > 256) seen.delete(seen.values().next().value ?? "")
				trigger(triggers[event.type])
			}
		})().catch((error) => {
			if (!controller.signal.aborted) {
				void stop()
				console.error(error)
			}
		})
		return async () => {
			controller.abort()
			await stop()
			live.socket?.disconnect()
			await Promise.all([
				toolHook.dispose(),
				registration.dispose(),
				rpc.dispose(),
				profiles.writes,
				...Array.from(pending, ([formID, { sessionID }]) =>
					ctx.session.form.cancel({ sessionID, formID }).catch(() => {}),
				),
			])
		}
	},
})
