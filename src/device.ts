import type { Plugin } from "@opencode/plugin"
import { DglabSocket, type DglabSocketV4Client, V4Channel } from "dglab-kit"
import { z } from "zod"

import { LanRelay, privateIPv4 } from "./lan.ts"
import { loadProfiles } from "./profiles.ts"
export const outputStates = [
	"No output detected or output too low",
	"Open circuit",
	"Output detected",
	"Output fault",
	"Output blocked",
]
const channelState = z.object(
	{
		isMuted: z.literal(false, { error: "Mute status" }),
		intensityMax: z.number({ error: "Dynamic limit" }).positive("Dynamic limit"),
		comfortLimit: z.object(
			{
				overheat: z.literal(false, { error: "Temperature" }),
				absoluteMax: z.number({ error: "Absolute limit" }).positive("Absolute limit"),
				comfortMax: z.number({ error: "Comfort limit" }).positive("Comfort limit"),
			},
			{ error: "Protection settings" },
		),
	},
	{ error: "Channel status" },
)
const warmup = z.object({ warmUpScale: z.number() })
const outcomes = {
	completed: "Completed",
	cleared: "Cleared",
	replaced: "Replaced",
	cancelled: "Cancelled",
}
const receipt = z.object({
	reason: z.enum(["completed", "cleared", "replaced", "cancelled"]),
})
export async function createDevice(ctx: Plugin.Context) {
	const profiles = await loadProfiles(ctx)
	const { settings, saved, state, names, profileFor, persist } = profiles
	const live = {
		socket: undefined as DglabSocketV4Client | undefined,
		link: "",
		relayName: "",
		waitingSlot: "",
		closing: false,
		lan: undefined as LanRelay | undefined,
		selected: undefined as { clientId: string; slotId: string } | undefined,
		active: false,
		revision: crypto.getRandomValues(new Uint32Array(1))[0] ?? 0,
		stopping: 0,
		busy: false,
	}
	const { url } = z.object({ url: z.string().default("wss://trex.dungeon-lab.cn/v4") }).parse(ctx.options ?? {})
	const controller = new AbortController()
	const { history, times } = state
	let capture: (() => void) | undefined
	const epoch = Date.now() - performance.now()
	const device = () =>
		live.selected && live.socket?.getClient(live.selected.clientId)?.getDevice(live.selected.slotId)
	function ceiling() {
		const slot = device()
		if (!live.socket?.targetId) return "Relay disconnected. Use /dglab connect or /dglab lan to pair again."
		if (!live.socket.clientIds.length) return "Relay connected. Scan the QR code with your phone."
		if (!slot)
			return live.socket.clients.some((c) => c.devices.length)
				? "No device selected. Open /dglab device to select a device."
				: "Phone paired. Waiting for devices. Check Bluetooth."
		if (slot.type !== "COYOTE_020" && slot.type !== "COYOTE_030") return "Supported devices are COYOTE V2 and V3."
		if (slot.slotState?.hasDevice === false) return "Device disconnected. Check Bluetooth."
		if (slot.slotState?.hasDevice !== true || !slot.props?.["connectState"])
			return "Connection status incomplete. Pair again in the app."
		if (slot.props["connectState"] !== "connected") return "The app reports that the device is offline."
		const channel = `channel${settings.channel}`
		const status = slot.props[`${channel}Status`]
		if (status !== undefined && status !== 0 && status !== 2)
			return `${settings.channel} channel fault (${typeof status === "number" ? status : "unknown"}). Check output protection in the app.`
		const { data, error } = channelState.safeParse(slot.slotState[channel])
		if (error) {
			const fields = error.issues.map(({ message }) => message)
			return `${settings.channel} channel safety check failed. Check ${fields.join(", ")}. Keep device protection enabled.`
		}
		const { comfortMax, absoluteMax } = data.comfortLimit
		return (
			Math.floor(Math.min(data.intensityMax, comfortMax, absoluteMax)) ||
			"Available limit too low. Check the channel status."
		)
	}
	async function stop() {
		live.active = false
		live.revision++
		const target = live.selected
		if (!target || !live.socket?.getClient(target.clientId)) return false
		try {
			live.stopping++
			await live.socket.clearOperate(target.clientId, {
				slotId: target.slotId,
				channel: V4Channel[settings.channel],
			})
			return true
		} catch {
			profiles.notice = "Stop unconfirmed. Stop output in the DG-LAB app immediately."
			return false
		} finally {
			live.stopping--
		}
	}
	async function connect(host?: string) {
		const relay = new URL(host ? `ws://${host}/v4` : url)
		const local = ["localhost", "127.0.0.1", "[::1]"].includes(relay.hostname) || privateIPv4.check(relay.hostname)
		if (relay.protocol !== "wss:" && !(local && relay.protocol === "ws:")) throw new Error("Use WSS")
		if (relay.username || relay.password) throw new Error("Relay credentials cannot be shared")
		live.lan = host ? new LanRelay(host) : undefined
		const current =
			live.lan?.socket ??
			new DglabSocket({
				url,
				connectTimeout: 8000,
				responseTimeout: 2000,
			})
		live.socket = current
		live.relayName = host ? `LAN ${host}` : relay.host
		live.revision++
		current.on("client-attached", (id) => {
			if (live.socket !== current) return
			void current.requestDevices(id).catch(() => {})
		})
		current.on("devices", (_, id) => {
			if (live.socket !== current) return
			if (
				live.waitingSlot &&
				current.clientIds.length === 1 &&
				current.getClient(id)?.getDevice(live.waitingSlot)
			) {
				live.selected = { clientId: id, slotId: live.waitingSlot }
				live.waitingSlot = ""
				live.revision++
			}
			if (live.selected?.clientId !== id) return
			capture?.()
			const max = ceiling()
			if (
				(live.active || live.busy) &&
				(typeof max === "string" ||
					Object.values(saved).some(({ intensity, paused }) => !paused && intensity > max))
			) {
				profiles.notice = typeof max === "string" ? max : "Feedback stopped because the app lowered the limit."
				void stop()
			}
			if (!device()) {
				live.waitingSlot = live.selected.slotId
				live.selected = undefined
				live.revision++
			}
		})
		current.on("client-disconnected", (id) => {
			if (live.socket !== current || live.selected?.clientId !== id) return
			live.waitingSlot = live.selected.slotId
			live.selected = undefined
			void stop()
		})
		current.on("close", () => {
			if (live.socket !== current) return
			if (!live.closing && !live.lan && live.link)
				profiles.notice = "Remote relay disconnected. Pair again with a new code."
			live.closing = false
			live.socket = undefined
			live.waitingSlot = ""
			live.lan = undefined
			live.selected = undefined
			live.link = ""
			live.relayName = ""
			void stop()
		})
		current.on("error", () => {
			profiles.notice = "Connection lost. Check the device and pair again in the app."
			current.disconnect()
		})
		const { targetId } = await current.connect().catch((error) => {
			current.disconnect()
			throw error
		})
		if (current !== live.socket || controller.signal.aborted || !targetId) return
		const address = live.lan?.server.address()
		if (address && typeof address !== "string") {
			relay.port = String(address.port)
			live.relayName = `LAN ${relay.host}`
		}
		relay.searchParams.set("tid", targetId)
		live.link = `https://dungeon-lab.cn/s/?v=1&action=socket&url=${encodeURIComponent(relay.href)}`
		profiles.notice = ""
	}
	function trigger(key: string, test = false) {
		const { duration, intensity, wave, paused, interval } = profileFor(key)
		const pulse = device()?.type === "COYOTE_030" ? wave : undefined
		if (paused) return `${names[key]} is paused.`
		if (!intensity) return `${names[key]} is off.`
		if ((!test && !live.active) || !live.selected || !live.socket) return "Feedback is off."
		if (live.busy || live.stopping) return "Device busy. Try again shortly."
		const started = performance.now()
		const now = epoch + started
		const remaining =
			Math.max((times["global"] ?? 0) + Number(settings.cooldown) * 1000, (times[key] ?? 0) + interval * 1000) -
			now
		if (remaining > 0) return `Cooldown active. Try again in ${Math.ceil(remaining / 1000)}s.`
		const max = ceiling()
		if (typeof max === "string" || intensity > max) {
			void stop()
			return "Device limits changed. Feedback stopped."
		}
		if (test) live.revision++
		const version = live.revision
		const record = `${new Date().toLocaleString("en-US")} · ${settings.channel} · ${test ? "Test " : ""}${names[key]} · Requested intensity ${intensity} · ${duration} ms`
		live.busy = true
		times["global"] = times[key] = now
		const { clientId, slotId } = live.selected
		const channel = V4Channel[settings.channel]

		const samples: string[] = []
		if (test) {
			capture = () => {
				const slot = device()
				const warm = warmup.safeParse(slot?.slotState?.[`channel${settings.channel}`]).data?.warmUpScale
				const intensity = slot?.props?.[`intensity${settings.channel}`]
				const status = slot?.props?.[`channel${settings.channel}Status`]
				const output = typeof status === "number" ? outputStates[status] : undefined
				const sample = `${Math.round(performance.now() - started)} ms · Warm-up ${warm ?? "Unknown"} · Intensity ${typeof intensity === "number" ? intensity : "Unknown"} · ${output ?? "Unknown status"}`
				if (samples.length === 12) samples.pop()
				samples.push(sample)
			}

			capture()
			state.diagnostics = "Waiting for device response"
		}
		const tasks = [
			live.socket.setTempIntensity(clientId, slotId, channel, intensity, duration, { immediate: true }),
		]
		if (pulse)
			tasks.push(
				live.socket.sendPulse(clientId, slotId, channel, duration, pulse.raw.slice(0, duration / 100), {
					immediate: true,
					version: 3,
				}),
			)
		const results = tasks.map(() => "Pending")
		const update = () =>
			`${record} · ${pulse?.label.en ?? "Intensity only"}\nIntensity ${results[0]}${results[1] ? ` · Waveform ${results[1]}` : ""}`
		history.unshift(update())
		history.splice(20)
		void persist("activity")
		void Promise.all(
			tasks.map((task, index) =>
				task
					.then((reply) => {
						const reason = receipt.safeParse(reply).data?.reason
						results[index] = reason ? outcomes[reason] : "Result unspecified"
						if (reason && reason !== "completed" && version === live.revision) {
							profiles.notice = "Device operation incomplete. Feedback stopped. Check history."
							void stop()
						}
					})
					.catch(() => {
						results[index] = "No confirmation"
						if (version === live.revision) {
							profiles.notice = "Send failed. Check the DG-LAB app."
							void stop()
						}
					})
					.finally(() => {
						history[0] = update()
					}),
			),
		).finally(() => {
			if (test) {
				capture = undefined
				state.diagnostics = [
					update(),
					...samples,
					samples.length === 1
						? "No status updates during the test. Warm-up could not be assessed."
						: "App readings do not confirm actual output.",
				].join("\n")
			}
			live.busy = false
			void persist("activity")
		})
		return ""
	}
	return {
		profiles,
		live,
		url,
		controller,
		device,
		ceiling,
		stop,
		connect,
		trigger,
	}
}
