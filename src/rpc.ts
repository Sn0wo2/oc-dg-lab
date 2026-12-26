import { Rpc } from "@opencode/plugin/rpc"
import { z } from "zod"

export const DG = Rpc.define({
	id: "oc-dg-lab",
	events: {},
	methods: {
		menu: {
			input: z.object({
				sessionID: z.string(),
				input: z.string(),
				revision: z.int().optional(),
				intensity: z.int().optional(),
			}),
			output: z.object({
				title: z.string(),
				choices: z.array(z.string()),
				labels: z.record(z.string(), z.string()).optional(),
				maximum: z.number(),
				prompt: z.string().optional(),
				returnTo: z.string().optional(),
				sent: z.boolean().optional(),
				revision: z.int(),
			}),
		},
		stop: { input: z.object({}), output: z.boolean() },
	},
})
