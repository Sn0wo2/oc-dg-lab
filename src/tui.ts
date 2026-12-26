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
					id: "dg.stop",
					title: "Stop DG-LAB feedback now",
					group: "DG-LAB",
					bind: "ctrl+alt+x",
					palette: true,
					async run() {
						const route = ctx.ui.router.current()
						const session = route.type === "session" ? ctx.data.session.get(route.sessionID) : undefined
						const location = session?.location ?? ctx.location ?? ctx.data.location.default()
						const stopped = await rpc.stop({}, { location }).catch(() => false)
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
