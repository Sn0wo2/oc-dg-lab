import type { Plugin } from "@opencode/plugin"
import QRCode from "qrcode"
import { z } from "zod"

import { type createDevice, outputStates } from "./device.ts"
import { LanRelay } from "./lan.ts"
import { main, more, options, waves, durations, intervals } from "./profiles.ts"
export function createMenu(ctx: Plugin.Context, runtime: Awaited<ReturnType<typeof createDevice>>) {
	const { profiles, live, url, controller, device, ceiling, stop, connect, trigger } = runtime
	const { settings, saved, stored, state, names, toolName, profileFor, persist } = profiles
	const { history } = state
	return async function menu(sessionID: string, input: string, intensity?: number, confirmed = false) {
		let maximum = 0
		let pairing = ""
		controller.signal.throwIfAborted()
		const [cmd, key, value] = input.trim().split(/\s+/)
		const event = key && Object.hasOwn(names, key) ? key : undefined
		const summary = (name: string) => {
			const { intensity, duration, wave: preset } = profileFor(name)
			const wave = device()?.type === "COYOTE_030" ? preset : undefined
			return `${names[name]} · ${intensity ? "Intensity " + intensity : "Off"} · ${duration} ms · ${wave?.label.en ?? "Intensity only"}${wave && wave.raw.length * 100 < duration ? ` (waveform ${wave.raw.length * 100} ms)` : ""}`
		}
		let prompt = ""
		let returnTo = "back"
		let heading = ""
		let text = ""
		let sent = false
		let choices: string[] = []
		const labels: Record<string, string> = {
			connect: "Remote pairing",
			lan: "LAN pairing",
			qr: "Show QR code",
			link: "Pairing link",
			settings: "Device & history",
			history: "Feedback history",
			diagnose: "Test diagnostics",
			device: "Select device",
			enable: "Enable automatic feedback",
			status: "Device status",
			disconnect: "Disconnect · Requires a new scan",
			channel: `Channel · ${settings.channel}`,
			cooldown: `Cooldown · ${settings.cooldown} s`,
			stop: "Stop feedback",
		}
		const add = (action: string, label: string) => {
			choices.push(action)
			labels[action] = label
		}
		const eventChoices = (list: string[] = main) => {
			for (const name of list) {
				const intensity = saved[name]?.intensity
				add(
					`event ${name}`,
					`${names[name]} · ${saved[name]?.paused ? "Paused" : intensity ? "Intensity " + intensity : "Off"}`,
				)
			}
			if (list === main) {
				add("tools", "Tool success")
				add("more", "More events")
			}
		}
		let save: Parameters<typeof persist>[0] | undefined
		if (["stop", "pause", "disable", "disconnect"].includes(cmd ?? "")) {
			await stop()
			if (cmd === "disconnect" && live.socket) {
				live.closing = true
				live.socket.disconnect()
			}
		} else if (
			live.socket &&
			!live.active &&
			(cmd === "resume" || (cmd === (live.lan ? "lan" : "connect") && live.socket.clientIds.length))
		) {
			const current = live.socket
			if (!current.clientIds.length) return menu(sessionID, "qr")
			await Promise.allSettled(current.clientIds.map((id) => current.requestDevices(id)))
			return menu(sessionID, live.selected ? "" : "device")
		} else if (["connect", "link", "qr", "lan"].includes(cmd ?? "")) {
			const ips = cmd === "lan" ? LanRelay.addresses() : []
			const host = key && ips.includes(key) ? key : ips.length === 1 ? ips[0] : undefined
			if (live.active) text = "Stop feedback before pairing."
			else if (live.socket && ((cmd === "connect" && live.lan) || (cmd === "lan" && !live.lan))) {
				text = `Connected to ${live.relayName}. Disconnect before switching.`
				choices = ["disconnect", "status"]
			} else if (!live.socket && cmd === "lan" && !host) {
				for (const ip of ips) add(`lan ${ip}`, ip)
				text = choices.length
					? "Select an address on the same network as your phone."
					: "No LAN address available."
			} else {
				try {
					if (!live.socket) await connect(host)
					if (!live.link) text = "Connecting…"
					else {
						pairing = live.link
						text =
							cmd === "link"
								? live.link
								: `${live.link}\n${await QRCode.toString(live.link, { type: "utf8", margin: 2 })}`
						choices = ["device", cmd === "link" ? "qr" : "link"]
					}
				} catch {
					text = host
						? `Could not start the LAN relay on ${host}.`
						: `Could not connect to ${URL.parse(url)?.host ?? "relay"}. Check your network or use LAN pairing.`
				}
			}
		} else if (cmd === "device") {
			if (live.selected && !key) returnTo = "settings"
			const slots = (live.socket?.clients ?? []).flatMap((client) =>
				client.devices.map((slot) => ({
					clientId: client.clientId,
					slotId: slot.slotId,
					name: slot.name,
				})),
			)
			if (key && !live.active && !live.busy && !live.stopping) {
				const slot = slots.find((s) => `${s.clientId}/${s.slotId}` === key)
				if (slot) {
					if (live.selected?.slotId === slot.slotId && live.selected.clientId === slot.clientId)
						return menu(sessionID, "back")
					live.waitingSlot = ""
					live.selected = slot
					state.slot = slot.slotId
					void persist("activity")
					live.revision++
					const max = ceiling()
					if (typeof max === "string") text = max
				} else text = "Device unavailable. Refresh the list."
			} else if (live.active) text = "Stop feedback before switching devices."
			else {
				if (!slots.length)
					text =
						ceiling().toString() +
						(live.lan && !live.socket?.clientIds.length ? `\n${live.lan.status}` : "")
				for (const slot of slots) {
					const name = (slot.name || "COYOTE") + (slot.slotId === state.slot ? " (last used)" : "")
					add(
						`device ${slot.clientId}/${slot.slotId}`,
						slots.length === 1 ? `Select ${name}` : `${name} · ${slot.clientId.slice(-4)}/${slot.slotId}`,
					)
				}
				if (!slots.length) {
					add("device", "Refresh devices")
				}
			}
		} else if (cmd === "enable" || (cmd === "mode" && key === "auto")) {
			const max = ceiling()
			const ready = Object.keys(names).filter((name) => saved[name]?.intensity && !saved[name]?.paused)
			if (!sessionID) text = "Open a session first."
			else if (live.active || live.busy || live.stopping)
				text = "Stop feedback and wait for the current operation to finish."
			else if (typeof max === "string") text = max
			else if (!ready.length) {
				text = "Set an intensity for at least one event."
				eventChoices()
			} else if (ready.some((name) => (saved[name]?.intensity ?? 0) > max)) {
				text = "An event exceeds the current app limit. Lower its intensity."
			} else if (key === "confirm" && confirmed) {
				live.active = true
				live.revision++
				profiles.notice = ""
			} else {
				text = [
					"Any session can trigger real output for these events. Confirm the wearer consents.",
					...ready.map(summary),
				].join("\n")
				choices.push("back")
				add("enable confirm", "Confirm and enable")
			}
		} else if (cmd === "tools" && live.selected) {
			heading = "Successful tool calls"
			const tools = new Set<string>()
			for (const { id } of await ctx.tool.list()) {
				const key = `tool:${id}`
				names[key] = toolName(id)
				tools.add(key)
			}
			for (const key of Object.keys(saved)) if (key.startsWith("tool:") && saved[key]?.intensity) tools.add(key)
			eventChoices([...tools])
			if (!tools.size) text = "No tools available."
		} else if (cmd === "more" && live.selected) {
			heading = "More events"
			eventChoices(more)
		} else if (
			["event", "simulate", "pulse", "wave", "duration", "intensity", "interval", "pauseEvent"].includes(
				cmd ?? "",
			)
		) {
			if (!live.selected) text = "Select a device first."
			else if (!event) eventChoices()
			else {
				const profile = profileFor(event)
				const back = `event ${event}`
				if (cmd === "event" && value === "send" && confirmed) {
					if (!sessionID) text = "Open a session first."
					else {
						text = trigger(event, true)
						if (!text) {
							sent = true
							text = `Requested feedback for ${names[event]}. Waiting for device response.`
						}
					}
				} else if ((live.active || live.stopping || live.busy) && (cmd !== "event" || value))
					text = "Stop feedback before editing events."
				else if (cmd === "intensity") {
					const max = ceiling()
					if (!sessionID) text = "Open a session first."
					else if (typeof max === "string") text = max
					else if (intensity === undefined) {
						maximum = max
						prompt = `intensity ${event}`
						returnTo = back
						text = `${names[event]} · Intensity 1–${max}. Enter 0 to disable this event.`
					} else if (!z.int().nonnegative().max(max).safeParse(intensity).success)
						text = "Invalid intensity or the limit changed."
					else {
						profile.intensity = intensity
						if (!intensity) profile.paused = false
						save = "feedback"
					}
				} else if (cmd === "pauseEvent" && profile.intensity && (value === "on" || value === "off")) {
					profile.paused = value === "on"
					save = "feedback"
				} else if (cmd === "interval") {
					if (intervals.includes(Number(value))) {
						profile.interval = Number(value)
						save = "feedback"
					} else {
						returnTo = back
						heading = `Global cooldown ${settings.cooldown} s · Longer interval applies`
						for (const sec of intervals)
							add(
								`interval ${event} ${sec}`,
								(sec === profile.interval ? "✓ " : "") + (sec ? `${sec} s` : "Use global"),
							)
					}
				} else if (cmd === "duration") {
					if (durations.includes(Number(value))) {
						profile.duration = Number(value)
						save = "durations"
					} else {
						for (const ms of durations)
							add(`duration ${event} ${ms}`, `${ms === profile.duration ? "✓ " : ""}${ms} ms`)
						returnTo = back
					}
				} else if (cmd === "pulse" || cmd === "wave") {
					const pick = waves.find((w) => w.id === value || w.label.cn === value)
					if (device()?.type !== "COYOTE_030") text = "Waveforms require a COYOTE V3."
					else if (pick || value === "off" || value === "default") {
						profile.wave = pick
						save = "feedback"
					} else {
						returnTo = back
						add(`pulse ${event} off`, `${profile.wave ? "" : "✓ "}Intensity only`)
						for (const w of waves)
							add(`pulse ${event} ${w.id}`, (profile.wave === w ? "✓ " : "") + w.label.en)
					}
				} else if (value === "off") {
					profile.intensity = 0
					profile.paused = false
					save = "feedback"
				} else if (value === "short" || value === "long") {
					profile.duration = value === "short" ? 200 : 400
					save = "durations"
				}
				if (save === "durations") stored[event] = profile.duration
				if (save === "feedback") {
					const { intensity, interval, paused, wave } = profile
					saved[event] = {
						intensity,
						interval,
						paused,
						wave: wave?.label.cn ?? "",
					}
				}
				if (!maximum && !choices.length && !text) {
					if (event.startsWith("tool:")) returnTo = "tools"
					else if (more.includes(event)) returnTo = "more"
					heading = `${names[event]} · Channel ${settings.channel}`
					if (!live.active) {
						add(`intensity ${event}`, `Intensity · ${profile.intensity || "Off"}`)
						add(`duration ${event}`, `Duration · ${profile.duration} ms`)
						if (device()?.type === "COYOTE_030") {
							const { wave, duration } = profile
							add(
								`pulse ${event}`,
								`Waveform · ${wave?.label.en ?? "Intensity only"}${wave && wave.raw.length * 100 < duration ? ` ${wave.raw.length * 100} ms` : ""}`,
							)
						}
						add(
							`interval ${event}`,
							`Cooldown · ${profile.interval ? Math.max(profile.interval, Number(settings.cooldown)) + " s" : "Use global"}`,
						)
						if (profile.intensity)
							add(
								`pauseEvent ${event} ${profile.paused ? "off" : "on"}`,
								profile.paused ? "Resume event" : "Pause event",
							)
					} else choices.push(returnTo)
					if (profile.intensity && !profile.paused) {
						add(`${back} send`, "Send once")
						if (live.active) heading = summary(event)
					} else if (live.active)
						text = profile.paused ? "This event is paused." : "No intensity set for this event."
				}
			}
		} else if (cmd === "settings" && live.selected) {
			choices = [
				...(live.active ? [] : ["channel", "cooldown", "device"]),
				"status",
				...(history.length ? ["history"] : []),
				...(state.diagnostics ? ["diagnose"] : []),
				"disconnect",
			]
		} else if (cmd === "diagnose") {
			text = state.diagnostics || "No test results yet."
		} else if (cmd === "mode" && key === "manual") {
			if (live.active) await stop()
		} else if (cmd === "channel" || cmd === "cooldown") {
			const option = options[cmd]
			const parsed = option.safeParse(key)
			if (live.active || live.stopping || live.busy) text = "Stop feedback before changing settings."
			else if (parsed.success) {
				Object.assign(settings, { [cmd]: parsed.data })
				save = "settings"
			} else {
				for (const name of option.options)
					add(
						`${cmd} ${name}`,
						cmd === "cooldown" ? `${name} s` : `${name === settings.channel ? "✓ " : ""}Channel ${name}`,
					)
				returnTo = "settings"
			}
		} else if (cmd === "status") {
			const max = ceiling()
			const props = device()?.props
			const actual = props?.[`intensity${settings.channel}`]
			const state = props?.[`channel${settings.channel}Status`]
			text = [
				live.active ? "Automatic feedback enabled" : "Manual only",
				typeof actual === "number" ? `App intensity ${actual}` : "",
				typeof state === "number" ? `Channel status · ${outputStates[state] ?? "Unknown"}` : "",
				live.relayName,
				live.lan?.status,
				typeof max === "string" ? max : `Available limit ${max}`,
				`Cooldown ${settings.cooldown} s · All sessions`,
			]
				.filter(Boolean)
				.join("\n")
		} else if (cmd === "history") text = history.join("\n") || "No feedback history yet."
		if (save) {
			live.revision++
			await persist(save)
		}
		controller.signal.throwIfAborted()
		if (!choices.length && !maximum) {
			returnTo = "close"
			if (!live.socket) choices = ["connect", "lan"]
			else if (!live.selected) choices = ["device", "qr", "status", "disconnect"]
			else {
				eventChoices()
				if (!live.active && Object.values(saved).some(({ intensity, paused }) => !paused && intensity))
					choices.push("enable")
				choices.push("settings")
			}
		}
		if ((live.active || live.busy) && !choices.includes("stop")) choices.unshift("stop")
		if (!maximum && !choices.includes(returnTo)) choices.push(returnTo)
		labels[returnTo] = "Back"
		const status = !live.socket
			? "○  Disconnected"
			: live.waitingSlot && !live.socket.clientIds.length
				? "◌  Phone disconnected · Waiting to reconnect"
				: !live.selected
					? live.socket.clientIds.length
						? "●  Paired · Select device"
						: "◌  Waiting for scan"
					: `${device()?.name ?? "DG-LAB"} · Channel ${settings.channel} · ${live.active ? "● Auto · All sessions" : "Manual"}`
		const title = [heading || status, profiles.notice, text].filter(Boolean).join("\n")
		return {
			title,
			choices,
			maximum,
			prompt,
			returnTo,
			revision: live.revision,
			pairing,
			labels,
			sent,
		}
	}
}
