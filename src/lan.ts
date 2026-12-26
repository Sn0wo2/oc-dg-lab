import type { IncomingMessage } from "node:http"
import { BlockList } from "node:net"
import { networkInterfaces } from "node:os"

import { DglabSocket } from "dglab-kit"
import { WebSocketServer, type WebSocket } from "ws"

export const privateIPv4 = new BlockList()
privateIPv4.addSubnet("10.0.0.0", 8)
privateIPv4.addSubnet("172.16.0.0", 12)
privateIPv4.addSubnet("192.168.0.0", 16)

export class LanRelay {
	static addresses() {
		return Object.values(networkInterfaces()).flatMap((interfaces) =>
			(interfaces ?? [])
				.filter(({ family, internal, address }) => family === "IPv4" && !internal && privateIPv4.check(address))
				.map(({ address }) => address),
		)
	}

	status = "Waiting for your phone. Check Wi-Fi, local network permissions and router isolation."
	readonly socket = new DglabSocket()
	readonly server: WebSocketServer

	constructor(host: string) {
		const { socket } = this
		const id = crypto.randomUUID()
		const peers = new Map<string, WebSocket>()
		const server = (this.server = new WebSocketServer({
			host,
			port: 0,
			path: "/v4",
			maxPayload: 256 * 1024,
			verifyClient: ({ req }: { req: IncomingMessage }) => {
				const address = URL.parse(req.url ?? "", "http://localhost")
				if (address?.searchParams.get("tid") !== id) {
					this.status = "Invalid pairing ID. Scan the current QR code."
					return false
				}
				return true
			},
		}))
		const heartbeat = setInterval(() => {
			for (const peer of peers.values()) peer.send('{"type":"heartbeat"}')
		}, 30_000)
		socket.on("close", () => {
			clearInterval(heartbeat)
			for (const peer of peers.values()) {
				peer.send(JSON.stringify({ type: "controller_disconnected", clientId: id }))
				peer.close(4000, "controller_disconnected")
			}
			server.close()
		})
		socket.setSender((raw) => {
			if (typeof raw !== "string") return
			const frame = JSON.parse(raw)
			if (frame.type === "ping") socket.handleMessage('{"type":"pong"}')
			else if (frame.type === "message")
				peers.get(frame.clientId)?.send(JSON.stringify({ type: "message", data: frame.data }))
		})
		server.on("error", (error) => socket.handleError(error))
		server.on("listening", () => socket.handleMessage(JSON.stringify({ type: "hello", clientId: id })))
		server.on("connection", (peer) => {
			this.status = "Phone connected."
			const clientId = crypto.randomUUID()
			peers.set(clientId, peer)
			peer.on("error", () => peer.terminate())
			peer.on("close", (code) => {
				peers.delete(clientId)
				if (!peers.size) this.status = `Phone disconnected (${code}). The pairing link is still valid.`
				if (socket.targetId) socket.handleMessage(JSON.stringify({ type: "client_disconnected", clientId }))
			})
			peer.on("message", (raw) => {
				try {
					if (!Buffer.isBuffer(raw)) return
					const frame = JSON.parse(raw.toString())
					if (frame.type === "ping") peer.send('{"type":"pong"}')
					else if (frame.type === "message")
						socket.handleMessage(JSON.stringify({ type: "message", clientId, data: frame.data }))
				} catch {
					peer.close(1007)
				}
			})
			peer.send(JSON.stringify({ type: "hello", clientId }))
			peer.send(JSON.stringify({ type: "controller_attached", clientId: id }))
			socket.handleMessage(JSON.stringify({ type: "client_attached", clientId }))
		})
	}
}
