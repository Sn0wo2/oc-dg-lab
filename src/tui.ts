import type { Plugin } from "@opencode/plugin/tui"

import { DG } from "./rpc.ts"

export default {
	id: "oc-dg-lab",
	setup(ctx) {
		const rpc = ctx.client.rpc(DG)
		ctx.keymap.layer(() => ({
			mode: "global",
			commands: [
				{
					id: "dg.menu",
					title: "DG-LAB",
					description: "DG-LAB · Pairing, devices and feedback",
					palette: true,
					slash: { name: "dglab", aliases: ["dg"], arguments: true },
					async run(input) {
						const route = ctx.ui.router.current()
						const sessionID = route.type === "session" ? route.sessionID : ""
						const request = {
							location: ctx.location ?? ctx.data.location.default(),
						}
						const { dialog, toast } = ctx.ui
						try {
							let action = input?.trim() ?? ""
							let revision: number | undefined
							let intensity: number | undefined
							while (true) {
								const menu = await rpc.menu(
									{
										sessionID,
										input: action,
										revision,
										intensity,
									},
									request,
								)
								revision = menu.revision
								intensity = undefined
								if (menu.maximum) {
									const raw = await dialog.prompt({
										title: "DG-LAB · Set intensity",
										description: menu.title,
									})
									action = menu.returnTo ?? "back"
									if (raw) {
										action = menu.prompt ?? ""
										if (/^\d+$/.test(raw.trim()) && Number.isSafeInteger(Number(raw)))
											intensity = Number(raw)
										else
											toast.show({
												message: "Enter a whole number",
												variant: "warning",
											})
									}
									continue
								}
								const [status, ...details] = menu.title.split("\n")
								if (menu.sent)
									toast.show({
										message: details.join("\n"),
										variant: "info",
									})
								else if (action === "status" && !details.length)
									await dialog.alert({
										title: "DG-LAB · Device status",
										message: menu.title,
									})
								else if (details.length)
									await dialog.alert({
										title: "DG-LAB",
										message: details.join("\n"),
									})
								const choice =
									(await dialog.select({
										title: "DG-LAB",
										placeholder: "Search actions",
										options: menu.choices.map((value) => {
											const [title, ...info] = (menu.labels?.[value] ?? value).split(" · ")
											return {
												title: title ?? value,
												value,
												category: status ?? "DG-LAB",
												footer: info.join(" · "),
											}
										}),
									})) ?? menu.returnTo
								if (!choice || choice === "close") return
								action = choice
							}
						} catch {
							toast.show({
								message: "Cannot reach DG-LAB. Reopen the menu.",
								variant: "error",
							})
						}
					},
				},
				{
					id: "dg.stop",
					title: "Stop DG-LAB feedback now",
					group: "DG-LAB",
					bind: "ctrl+alt+x",
					palette: true,
					async run() {
						const stopped = await rpc
							.stop(
								{},
								{
									location: ctx.location ?? ctx.data.location.default(),
								},
							)
							.catch(() => false)
						ctx.ui.toast.show(
							stopped
								? {
										message: "DG-LAB feedback stopped",
										variant: "success",
									}
								: {
										message: "Stop unconfirmed. Stop output in the DG-LAB app immediately.",
										variant: "error",
									},
						)
					},
				},
			],
		}))
	},
} satisfies Plugin.Definition
