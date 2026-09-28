import { randomUUID } from 'node:crypto'
import http from 'node:http'
import QRCode from 'qrcode'
import { WebSocket, WebSocketServer } from 'ws'
import {
  MOBILE_MAX_FRAME_BYTES,
  MOBILE_PROTOCOL_VERSION,
  type MobileEnvelope,
  type MobileErrorCode,
  mobileErrorSchema,
  mobileQrSchema,
  mobileRequestSchema,
} from '../../src/lib/mobile'
import { MOBILE_V2, mobileV2QrSchema, mobileV2RequestSchema } from '../../src/lib/mobile/v2'
import { canonicalBase64ByteLength } from '../../src/lib/mobile/workspaceSave'
import { performanceTracker } from '../services/performance'
import {
  hasMobileClientFeature,
  type MobileClientFeature,
  parseMobileClientFeatures,
} from './clientFeatures'
import { settleGatewayDispatchFailure } from './gatewayError'
import { MobilePresenceRegistry } from './gatewayPresence'
import { recoverDedicatedV2Request, recoverPendingV2Request } from './gatewayRecovery'
import {
  type Client,
  canReceiveScopedEvent,
  canReceiveThreadEvent,
  filterThreadEvents,
  isRecord,
  MAX_CLIENTS,
  MAX_RING,
  type MobileGatewayDeps,
  type MobileGatewayOptions,
  projectV2Response,
  RING_TTL_MS,
  type RingItem,
  replayFrom,
  requiredScope,
  ringBytes,
  SCOPES,
  withinRate,
} from './gatewaySupport'
import type { MobileDevice } from './store'
import { isVerifiedTailscaleAddress } from './tailscale'
import { toLegacyMobileRequest } from './v2Adapter'

export type { MobileGatewayDeps, MobileGatewayOptions } from './gatewaySupport'

const noReplayLedger = {
  completeRequest: (_deviceId: string, _requestId: string, _response: MobileEnvelope): void =>
    undefined,
  markRequestUncertain: (_deviceId: string, _requestId: string): void => undefined,
}

function isEphemeralGitRead(protocolVersion: 1 | 2, op: string): boolean {
  return (
    protocolVersion === MOBILE_V2 &&
    (op === 'git.status' ||
      op === 'git.diff' ||
      op === 'git.commit.preview' ||
      op === 'git.commit.receipt' ||
      op === 'git.push.receipt')
  )
}

/**
 * Stage/unstage have a durable, canonical request binding of their own. The
 * generic gateway ledger keys only by device and request ID, so it must never
 * short-circuit that binding with a cached envelope.
 */
function hasDedicatedGitMutationReplay(protocolVersion: 1 | 2, op: string): boolean {
  return (
    protocolVersion === MOBILE_V2 &&
    (op === 'git.stage' || op === 'git.unstage' || op === 'git.commit' || op === 'git.push')
  )
}

/** The owner that is permitted to deduplicate or replay a request ID. */
export function mobileGatewayReplayOwner(
  protocolVersion: 1 | 2,
  op: string
): 'gateway' | 'dedicated' | 'none' {
  if (isEphemeralGitRead(protocolVersion, op)) return 'none'
  return hasDedicatedGitMutationReplay(protocolVersion, op) ? 'dedicated' : 'gateway'
}

export class MobileGateway {
  private readonly serverInstanceId = randomUUID()
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: MOBILE_MAX_FRAME_BYTES,
  })
  private readonly clients = new Set<Client>()
  private readonly reservations = new Map<
    WebSocket,
    {
      reservationId: string
      ticket: string
      credential: string
      deviceId: string
      displayName: string
      scopes: string[]
      clientFeatures: readonly MobileClientFeature[]
    }
  >()
  private readonly ring: RingItem[] = []
  private server: http.Server | null = null
  private sequence = 0
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null

  private readonly verifyAddress: (address: string) => boolean
  private readonly presence: MobilePresenceRegistry

  constructor(
    private readonly deps: MobileGatewayDeps,
    options: MobileGatewayOptions = {}
  ) {
    this.verifyAddress = options.verifyAddress ?? isVerifiedTailscaleAddress
    this.presence = new MobilePresenceRegistry({
      listProjects: deps.listProjects,
      listThreads: deps.listThreads,
      onChanged: deps.onPresenceChanged,
    })
    this.wss.on('connection', (socket, request) =>
      this.handleConnection(socket, request.url === '/mobile/v2' ? MOBILE_V2 : 1)
    )
  }

  getInstanceId(): string {
    return this.serverInstanceId
  }

  presenceForConnection(deviceId: string, connectionId: string) {
    return this.presence.forConnection(this.clients, deviceId, connectionId)
  }

  async createPairing(
    address: string,
    port = 8788
  ): Promise<{ payload: string; qrDataUrl: string }> {
    if (!this.verifyAddress(address))
      throw new Error('Selected address is not a verified local Tailscale address.')
    const ticket = this.deps.store.createTicket(120_000)
    const payload = mobileQrSchema.parse({
      type: 'openpi-mobile-pair',
      version: MOBILE_PROTOCOL_VERSION,
      hostId: this.deps.store.hostId(),
      endpoint: `ws://${address}:${port}/mobile/v1`,
      ticket: ticket.ticket,
      expiresAt: ticket.expiresAt.toISOString(),
    })
    return {
      payload: JSON.stringify(payload),
      qrDataUrl: await QRCode.toDataURL(JSON.stringify(payload)),
    }
  }

  async createPairingV2(
    address: string,
    port = 8788
  ): Promise<{ payload: string; qrDataUrl: string }> {
    if (!this.verifyAddress(address))
      throw new Error('Selected address is not a verified local Tailscale address.')
    const ticket = this.deps.store.createTicket(120_000)
    const payload = mobileV2QrSchema.parse({
      type: 'openpi-mobile-pair',
      version: MOBILE_V2,
      hostId: this.deps.store.hostId(),
      endpoint: `ws://${address}:${port}/mobile/v2`,
      ticket: ticket.ticket,
      expiresAt: ticket.expiresAt.toISOString(),
    })
    return {
      payload: JSON.stringify(payload),
      qrDataUrl: await QRCode.toDataURL(JSON.stringify(payload)),
    }
  }

  async start(address: string, port = 8788): Promise<void> {
    if (this.server) return
    if (!this.verifyAddress(address))
      throw new Error('Gateway refuses non-Tailscale or unverified addresses.')
    const server = http.createServer((_request, response) => {
      response.writeHead(404)
      response.end()
    })
    server.on('upgrade', (request, socket, head) => {
      if (request.url !== '/mobile/v1' && request.url !== '/mobile/v2') {
        socket.destroy()
        return
      }
      this.wss.handleUpgrade(request, socket, head, (client) =>
        this.wss.emit('connection', client, request)
      )
    })
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off('listening', onListening)
        server.close()
        reject(error)
      }
      const onListening = () => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, address)
    })
    this.server = server
    this.heartbeatTimer = setInterval(() => {
      this.presence.expire(this.clients)
      for (const client of this.clients) {
        if (client.socket.readyState === WebSocket.OPEN) client.socket.ping()
      }
    }, 15_000)
  }

  stop(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
    for (const client of this.clients) {
      this.presence.clear(client)
      client.socket.close(1001, 'Desktop gateway stopped')
    }
    this.clients.clear()
    this.server?.close()
    this.server = null
  }

  destroy(): void {
    this.stop()
    this.wss.close()
  }

  isRunning(): boolean {
    return this.server !== null
  }

  closeDevice(deviceId: string): void {
    for (const client of this.clients)
      if (client.device.deviceId === deviceId) {
        this.presence.clear(client)
        client.socket.close(1008, 'Device revoked')
      }
  }

  broadcast(
    envelope: Omit<MobileEnvelope, 'protocolVersion' | 'serverInstanceId' | 'sequence'>
  ): void {
    const full: MobileEnvelope = {
      ...envelope,
      protocolVersion: MOBILE_PROTOCOL_VERSION,
      serverInstanceId: this.serverInstanceId,
      sequence: ++this.sequence,
    }
    this.ring.push({ sequence: this.sequence, at: Date.now(), envelope: full })
    while (
      this.ring.length > MAX_RING ||
      Date.now() - (this.ring[0]?.at ?? Date.now()) > RING_TTL_MS ||
      ringBytes(this.ring) > 2 * 1024 * 1024
    )
      this.ring.shift()
    const encoded = JSON.stringify(full)
    for (const client of this.clients) {
      if (client.socket.readyState !== WebSocket.OPEN) continue
      if (!canReceiveThreadEvent(client, full.threadId)) continue
      if (!canReceiveScopedEvent(client, full)) continue
      if (client.socket.bufferedAmount > 1024 * 1024) {
        client.socket.close(1013, 'Client queue saturated')
        continue
      }
      if (Buffer.byteLength(encoded) > 256 * 1024) continue
      client.socket.send(encoded)
    }
  }

  private handleConnection(socket: WebSocket, protocolVersion: 1 | 2): void {
    let client: Client | null = null
    const timeout = setTimeout(
      () => {
        if (!client) socket.close(1008, 'Authentication required')
      },
      protocolVersion === MOBILE_V2 ? 120_000 : 5_000
    )
    socket.on('message', (raw) => {
      void this.handleMessage(socket, client, protocolVersion, raw.toString())
        .then((next) => {
          client = next ?? client
        })
        .catch(() => socket.close(1008, 'Invalid request'))
    })
    socket.on('close', () => {
      clearTimeout(timeout)
      if (client) {
        this.presence.clear(client)
        this.clients.delete(client)
      }
      this.reservations.delete(socket)
    })
  }

  private async handleMessage(
    socket: WebSocket,
    current: Client | null,
    protocolVersion: 1 | 2,
    text: string
  ): Promise<Client | null> {
    if (Buffer.byteLength(text, 'utf8') > MOBILE_MAX_FRAME_BYTES) {
      socket.close(1009, 'Frame too large')
      return current
    }
    const raw: unknown = JSON.parse(text)
    if (!current) return this.authenticate(socket, raw, protocolVersion)
    const client = current
    const request =
      client.protocolVersion === MOBILE_V2
        ? mobileV2RequestSchema.safeParse(raw)
        : mobileRequestSchema.safeParse(raw)
    if (!request.success) {
      this.sendError(
        socket,
        undefined,
        'invalid_request',
        'Request failed protocol validation.',
        client.protocolVersion
      )
      return current
    }
    const scope = requiredScope(request.data.payload.op)
    if (!scope) {
      this.sendError(
        socket,
        request.data.requestId,
        'invalid_request',
        'Request is not available on this protocol version.',
        client.protocolVersion
      )
      return client
    }
    const initialPromptScopeRequired =
      request.data.payload.op === 'thread.create' &&
      'initialPrompt' in request.data.payload &&
      typeof request.data.payload.initialPrompt === 'string' &&
      request.data.payload.initialPrompt.length > 0
    const legacySteerScope =
      request.data.payload.op === 'thread.steer' && client.device.scopes.includes('threads:queue')
    const legacyRunInputScope =
      (request.data.payload.op === 'run.answer_input' ||
        request.data.payload.op === 'goal.answer_input') &&
      client.device.scopes.includes('runs:answer_input')
    const legacyModelScope =
      scope === 'models:select' && client.device.scopes.includes('threads:prompt')
    const legacyReviewScope =
      scope === 'review:read' && client.device.scopes.includes('threads:read')
    if (
      !client.device.scopes.includes(scope) &&
      !legacyModelScope &&
      !legacyReviewScope &&
      !legacySteerScope &&
      !legacyRunInputScope
    ) {
      this.sendError(
        socket,
        request.data.requestId,
        'scope_denied',
        'Device scope does not permit this request.',
        client.protocolVersion
      )
      return client
    }
    if (initialPromptScopeRequired && !client.device.scopes.includes('threads:prompt')) {
      this.sendError(
        socket,
        request.data.requestId,
        'scope_denied',
        'Initial prompts require the threads:prompt scope.',
        client.protocolVersion
      )
      return client
    }
    const uploadBytes =
      request.data.payload.op === 'workspace.file.save.chunk'
        ? (canonicalBase64ByteLength(request.data.payload.data) ?? 0)
        : 0
    if (!withinRate(client, request.data.payload.op, uploadBytes)) {
      this.sendError(
        socket,
        request.data.requestId,
        'rate_limited',
        'Request rate exceeded.',
        client.protocolVersion
      )
      return client
    }
    const openedThreadId =
      request.data.payload.op === 'thread.open' ? request.data.threadId : undefined
    const replayOwner = mobileGatewayReplayOwner(client.protocolVersion, request.data.payload.op)
    const usesGatewayReplay = replayOwner === 'gateway'
    const dedicatedRecovery =
      replayOwner === 'dedicated' && request.data.protocolVersion === MOBILE_V2
        ? await recoverDedicatedV2Request({
            recover: this.deps.recoverV2Request,
            device: client.device,
            request: request.data,
            session: {
              connectionId: client.connectionId,
              clientFeatures: client.clientFeatures ?? [],
            },
            response: (payload) =>
              this.response(
                request.data.requestId,
                payload,
                client.protocolVersion,
                request.data.payload.op
              ),
            error: (code, message) =>
              this.errorEnvelope(request.data.requestId, code, message, client.protocolVersion),
          })
        : null
    if (dedicatedRecovery) {
      socket.send(JSON.stringify(dedicatedRecovery))
      return client
    }
    const ledger = usesGatewayReplay
      ? this.deps.store.beginRequest(client.device.deviceId, request.data.requestId)
      : null
    if (ledger?.state === 'completed' && ledger.response) {
      if (openedThreadId) client.subscriptions.add(openedThreadId)
      socket.send(JSON.stringify(ledger.response))
      return client
    }
    if (ledger?.state === 'pending' || ledger?.state === 'uncertain') {
      const recovered =
        request.data.protocolVersion === MOBILE_V2
          ? await recoverPendingV2Request({
              recover: this.deps.recoverV2Request,
              ledger: this.deps.store,
              device: client.device,
              request: request.data,
              session: {
                connectionId: client.connectionId,
                clientFeatures: client.clientFeatures ?? [],
              },
              response: (payload) =>
                this.response(
                  request.data.requestId,
                  payload,
                  client.protocolVersion,
                  request.data.payload.op
                ),
              error: (code, message) =>
                this.errorEnvelope(request.data.requestId, code, message, client.protocolVersion),
            })
          : null
      if (recovered) {
        client.seen.set(request.data.requestId, { at: Date.now(), response: recovered })
        socket.send(JSON.stringify(recovered))
        return client
      }
      if (ledger.state === 'uncertain') {
        this.sendError(
          socket,
          request.data.requestId,
          'request_outcome_unknown',
          'Request outcome is unknown; do not retry automatically.',
          client.protocolVersion
        )
        return client
      }
      this.sendError(
        socket,
        request.data.requestId,
        'request_in_progress',
        'Request is already in progress.',
        client.protocolVersion
      )
      return client
    }
    const prior = usesGatewayReplay ? client.seen.get(request.data.requestId) : undefined
    if (prior && Date.now() - prior.at < 10 * 60_000) {
      if (openedThreadId) client.subscriptions.add(openedThreadId)
      socket.send(JSON.stringify(prior.response))
      return client
    }
    const roundTripStartedAt = performanceTracker.now()
    try {
      const response =
        request.data.protocolVersion === MOBILE_V2 && request.data.payload.op === 'presence.update'
          ? this.presence.update(client, request.data.payload)
          : request.data.protocolVersion === MOBILE_V2 &&
              request.data.payload.op === 'presence.clear'
            ? this.presence.clear(client)
            : request.data.protocolVersion === MOBILE_V2
              ? await (this.deps.dispatchV2
                  ? this.deps.dispatchV2(client.device, request.data, {
                      connectionId: client.connectionId,
                      clientFeatures: client.clientFeatures ?? [],
                    })
                  : this.deps.dispatch(client.device, toLegacyMobileRequest(request.data)))
              : await this.deps.dispatch(client.device, request.data)
      const requestedCursor =
        'cursor' in request.data.payload ? request.data.payload.cursor : undefined
      const catalogCursor = typeof requestedCursor === 'number' ? requestedCursor : undefined
      const responsePayload =
        request.data.payload.op === 'sync'
          ? {
              ...(isRecord(response) ? response : {}),
              ...this.replayForClient(client, catalogCursor),
            }
          : response
      const envelope = this.response(
        request.data.requestId,
        responsePayload,
        client.protocolVersion,
        request.data.payload.op,
        catalogCursor
      )
      if (usesGatewayReplay) {
        this.deps.store.completeRequest(client.device.deviceId, request.data.requestId, envelope)
        client.seen.set(request.data.requestId, { at: Date.now(), response: envelope })
        while (client.seen.size > 256) client.seen.delete(client.seen.keys().next().value ?? '')
      }
      if (openedThreadId) client.subscriptions.add(openedThreadId)
      socket.send(JSON.stringify(envelope))
      if (request.data.payload.op === 'scope.upgrade.confirm') {
        if (isRecord(response) && Array.isArray(response.scopes)) {
          const scopes = response.scopes.filter(
            (scope): scope is string => typeof scope === 'string'
          )
          client.device = { ...client.device, scopes }
        }
        const closeAfterResponse = setTimeout(
          () => socket.close(4001, 'Editor access changed; reconnecting is required.'),
          0
        )
        closeAfterResponse.unref?.()
      }
    } catch (error) {
      const settled = settleGatewayDispatchFailure(
        usesGatewayReplay ? this.deps.store : noReplayLedger,
        {
          deviceId: client.device.deviceId,
          requestId: request.data.requestId,
          protocolVersion: client.protocolVersion,
          serverInstanceId: this.serverInstanceId,
          error,
        }
      )
      if (usesGatewayReplay && settled.replayable) {
        client.seen.set(request.data.requestId, { at: Date.now(), response: settled.envelope })
        while (client.seen.size > 256) client.seen.delete(client.seen.keys().next().value ?? '')
      }
      socket.send(JSON.stringify(settled.envelope))
    } finally {
      performanceTracker.record('mobile_round_trip', performanceTracker.now() - roundTripStartedAt)
    }
    return client
  }

  private authenticate(socket: WebSocket, raw: unknown, protocolVersion: 1 | 2): Client | null {
    if (
      !isRecord(raw) ||
      !['pair', 'auth', 'pair.begin', 'pair.confirm'].includes(
        typeof raw.kind === 'string' ? raw.kind : ''
      )
    ) {
      this.sendError(socket, undefined, 'unauthorized', 'Pair or auth is required.')
      return null
    }
    if (raw.kind === 'pair.begin' && protocolVersion === MOBILE_V2) {
      if (typeof raw.ticket !== 'string' || !this.deps.store.hasTicket(raw.ticket)) {
        this.sendError(socket, undefined, 'unauthorized', 'Pairing ticket is expired or invalid.')
        return null
      }
      if (this.clients.size + this.reservations.size >= MAX_CLIENTS) {
        this.sendError(socket, undefined, 'unauthorized', 'Device limit reached.')
        return null
      }
      const reservation = {
        reservationId: randomUUID(),
        ticket: raw.ticket,
        credential: randomUUID() + randomUUID(),
        deviceId: randomUUID(),
        displayName: typeof raw.displayName === 'string' ? raw.displayName : 'Android device',
        scopes: [...SCOPES],
        clientFeatures: parseMobileClientFeatures(raw, protocolVersion),
      }
      this.reservations.set(socket, reservation)
      socket.send(
        JSON.stringify({
          kind: 'pairing_provisional',
          protocolVersion: MOBILE_V2,
          reservationId: reservation.reservationId,
          deviceId: reservation.deviceId,
          credential: reservation.credential,
          scopes: reservation.scopes,
        })
      )
      return null
    }
    if (raw.kind === 'pair.confirm' && protocolVersion === MOBILE_V2) {
      const reservation = this.reservations.get(socket)
      if (
        !reservation ||
        raw.reservationId !== reservation.reservationId ||
        raw.credential !== reservation.credential
      ) {
        this.sendError(socket, undefined, 'unauthorized', 'Pairing confirmation is invalid.')
        return null
      }
      if (!this.deps.store.consumeTicket(reservation.ticket)) {
        this.sendError(
          socket,
          undefined,
          'unauthorized',
          'Pairing ticket is expired or already used.'
        )
        return null
      }
      const created = this.deps.store.createDeviceWithCredential(
        reservation.displayName,
        reservation.scopes,
        reservation.credential,
        reservation.deviceId
      )
      this.reservations.delete(socket)
      socket.send(
        JSON.stringify({
          kind: 'paired',
          protocolVersion: MOBILE_V2,
          deviceId: created.device.deviceId,
          credential: created.credential,
          scopes: reservation.scopes,
        })
      )
      return this.attach(socket, created.device, protocolVersion, reservation.clientFeatures)
    }
    if (raw.kind === 'pair') {
      if (typeof raw.ticket !== 'string') {
        this.sendError(socket, undefined, 'unauthorized', 'Pairing ticket is invalid.')
        return null
      }
      if (!this.deps.store.consumeTicket(raw.ticket) || this.clients.size >= MAX_CLIENTS) {
        this.sendError(
          socket,
          undefined,
          'unauthorized',
          'Pairing ticket is expired or device limit reached.'
        )
        return null
      }
      const created = this.deps.store.createDevice(
        typeof raw.displayName === 'string' ? raw.displayName : 'Android device',
        [...SCOPES]
      )
      socket.send(
        JSON.stringify({
          kind: 'paired',
          protocolVersion: MOBILE_PROTOCOL_VERSION,
          deviceId: created.device.deviceId,
          credential: created.credential,
          scopes: SCOPES,
        })
      )
      return this.attach(socket, created.device, protocolVersion)
    }
    const device =
      typeof raw.credential === 'string' ? this.deps.store.authenticate(raw.credential) : null
    if (!device || device.revoked || this.clients.size >= MAX_CLIENTS) {
      this.sendError(
        socket,
        undefined,
        device?.revoked ? 'revoked' : 'unauthorized',
        'Credential is not accepted.'
      )
      return null
    }
    return this.attach(
      socket,
      device,
      protocolVersion,
      parseMobileClientFeatures(raw, protocolVersion)
    )
  }

  private attach(
    socket: WebSocket,
    device: MobileDevice,
    protocolVersion: 1 | 2,
    clientFeatures: readonly MobileClientFeature[] = []
  ): Client {
    const client: Client = {
      socket,
      device,
      protocolVersion,
      connectionId: randomUUID(),
      presence: null,
      subscriptions: new Set(),
      seen: new Map(),
      windowStarted: Date.now(),
      requestCount: 0,
      mutationCount: 0,
      clientFeatures,
      uploadWindowStarted: Date.now(),
      uploadChunkCount: 0,
      uploadBytes: 0,
    }
    this.clients.add(client)
    socket.send(
      JSON.stringify({
        kind: 'authenticated',
        protocolVersion,
        serverInstanceId: this.serverInstanceId,
        deviceId: device.deviceId,
        scopes: device.scopes,
        ...(protocolVersion === MOBILE_V2
          ? { features: mobileServerFeatures(clientFeatures) }
          : {}),
      })
    )
    return client
  }

  private replayForClient(client: Client, cursor: number | undefined) {
    const replay = replayFrom(this.ring, cursor, this.sequence)
    if (replay.mode === 'snapshot') return replay
    return {
      mode: 'replay' as const,
      events: filterThreadEvents(client, replay.events),
      cursor: replay.cursor,
    }
  }

  private response(
    requestId: string,
    payload: unknown,
    protocolVersion: 1 | 2 = 1,
    op?: string,
    cursor?: number
  ): MobileEnvelope {
    return {
      protocolVersion,
      kind: 'response',
      requestId,
      serverInstanceId: this.serverInstanceId,
      payload:
        protocolVersion === MOBILE_V2 && op ? projectV2Response(op, payload, cursor ?? 0) : payload,
    }
  }
  private sendError(
    socket: WebSocket,
    requestId: string | undefined,
    code: MobileErrorCode,
    message: string,
    protocolVersion: 1 | 2 = 1
  ): void {
    socket.send(JSON.stringify(this.errorEnvelope(requestId, code, message, protocolVersion)))
  }

  private errorEnvelope(
    requestId: string | undefined,
    code: MobileErrorCode,
    message: string,
    protocolVersion: 1 | 2
  ): MobileEnvelope {
    const payload = mobileErrorSchema.parse({ code, message })
    return {
      protocolVersion,
      kind: 'error',
      ...(requestId ? { requestId } : {}),
      serverInstanceId: this.serverInstanceId,
      payload,
    }
  }
}

export function mobileServerFeatures(features: readonly MobileClientFeature[]): string[] {
  return [
    'editor_grants_v1',
    'approval_v2',
    ...(hasMobileClientFeature(features, 'git_commit_v1') ? ['git_commit_v1'] : []),
    ...(hasMobileClientFeature(features, 'git_push_v1') ? ['git_push_v1'] : []),
    ...(hasMobileClientFeature(features, 'factory_read_v1') ? ['factory_read_v1'] : []),
    ...(hasMobileClientFeature(features, 'service_links_v1') ? ['service_links_v1'] : []),
  ]
}

export { projectProjects, projectThreads } from './gatewaySupport'
