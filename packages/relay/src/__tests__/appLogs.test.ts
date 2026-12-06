import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { WebSocket } from 'ws'
import { systemTimerScheduler } from '../lib/trailingRequester'
import { RelayServer } from '../RelayServer'
import { signJwt, hashPat } from '../middleware/auth'
import { closeDb, getDb, initDb } from '../db'
import { barrier, waitForOpen, waitForType, waitForTypeOrNull } from '@tapflowio/test-utils'
import type { AgentRegistered, AppLogsUnwatch, AppLogsWatch, BrowserInbound, NetworkWatch } from '@tapflowio/protocol'

describe('app log routing', () => {
  let server: RelayServer
  let port: number
  let tmpDir: string
  let buildFile: string

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tapflow-app-logs-'))
    buildFile = path.join(tmpDir, 'demo.app.zip')
    fs.writeFileSync(buildFile, 'test build')
    initDb(path.join(tmpDir, 'test.db'))
  })

  afterAll(() => {
    closeDb()
    fs.rmSync(tmpDir, { recursive: true })
  })

  beforeEach(async () => {
    server = new RelayServer({ port: 0 })
    await server.start()
    port = (server.address() as { port: number }).port
  })

  afterEach(async () => {
    await server.stop()
  })

  function insertBuild(bundleId = 'com.example.logs'): number {
    const db = getDb()
    db.prepare(`INSERT INTO apps (name, platform) VALUES ('Demo', 'ios')`).run()
    const app = db.prepare('SELECT id FROM apps ORDER BY id DESC LIMIT 1').get() as { id: number }
    const result = db.prepare(`
      INSERT INTO builds (app_id, version_name, build_number, bundle_id, file_path, platform)
      VALUES (?, '1.0.0', '1', ?, ?, 'ios')
    `).run(app.id, bundleId, buildFile)
    return Number(result.lastInsertRowid)
  }

  it('delivers text to the holder and refuses a different agent claiming that session', async () => {
    const open = async () => {
      const socket = new WebSocket(`ws://localhost:${port}`)
      await waitForOpen(socket)
      return socket
    }
    const register = async (name: string) => {
      const agent = await open()
      agent.send(
        JSON.stringify({
          type: 'agent:register',
          platform: 'ios',
          agentName: name,
          devices: [{ id: 'device-1', name: 'iPhone', platform: 'ios', status: 'booted' }],
        })
      )
      const registered = await waitForType<AgentRegistered>(agent, 'agent:registered')
      return { agent, sessionId: registered.registeredSessions[0]!.sessionId }
    }

    const first = await register('app-log-owner')
    const other = await register('app-log-outsider')
    const browser = await open()
    browser.send(JSON.stringify({ type: 'session:start', sessionId: first.sessionId }))
    await waitForType(browser, 'session:joined')

    const buildId = insertBuild()
    const forwardedLaunch = waitForType(first.agent, 'app:launch')
    browser.send(JSON.stringify({ type: 'app:launch', requestId: 'launch-1', sessionId: first.sessionId, buildId }))
    await forwardedLaunch
    const launchDone = waitForType(browser, 'app:launch-done')
    first.agent.send(JSON.stringify({ type: 'app:launch-done', requestId: 'launch-1', sessionId: first.sessionId }))
    await launchDone

    const text = 'raw app output\nnext line\t\u0000🚀'
    first.agent.send(JSON.stringify({ type: 'app:log', sessionId: first.sessionId, launchId: 'launch-1', text }))
    const delivered = await waitForType<BrowserInbound>(browser, 'app:log')
    expect(delivered).toEqual({ type: 'app:log', sessionId: first.sessionId, launchId: 'launch-1', text })

    other.agent.send(
      JSON.stringify({ type: 'app:log', sessionId: first.sessionId, launchId: 'launch-1', text: 'spoofed' })
    )
    await barrier(other.agent)
    await barrier(browser)
    expect(await waitForTypeOrNull(browser, 'app:log', 0)).toBeNull()

    first.agent.close()
    other.agent.close()
    browser.close()
  })

  describe('app log watch', () => {
    const open = async (headers: Record<string, string> = {}) => {
      const socket = new WebSocket(`ws://localhost:${port}`, { headers })
      await waitForOpen(socket)
      return socket
    }
    const register = async (capabilities: string[] = ['app-logs', 'app-log-watch'], headers: Record<string, string> = {}, agentName = 'watcher', platform: 'ios' | 'android' = 'ios') => {
      const agent = await open(headers)
      agent.send(JSON.stringify({
        type: 'agent:register', platform, agentName, capabilities,
        devices: [{ id: 'device-1', name: 'Test device', platform, status: 'booted' }],
      }))
      const registered = await waitForType<AgentRegistered>(agent, 'agent:registered')
      return { agent, sessionId: registered.registeredSessions[0]!.sessionId, features: registered.features }
    }
    const join = async (sessionId: string, clientKind: 'dashboard' | 'mcp' = 'dashboard', headers = {}) => {
      const browser = await open(headers)
      browser.send(JSON.stringify({ type: 'session:start', sessionId, clientKind }))
      await waitForType(browser, 'session:joined')
      return browser
    }
    /** Installs a build through the relay and answers it from the agent, as a dashboard does after a boot. */
    const install = async (agent: WebSocket, browser: WebSocket, sessionId: string, buildId = insertBuild()) => {
      const forwarded = waitForType(agent, 'app:install')
      browser.send(JSON.stringify({ type: 'app:install', requestId: 'install-1', sessionId, buildId }))
      await forwarded
      const done = waitForType(browser, 'app:install-done')
      agent.send(JSON.stringify({ type: 'app:install-done', requestId: 'install-1', sessionId }))
      await done
      return buildId
    }

    describe('network inspection', () => {
      let cookie: string
      beforeAll(() => {
        const email = 'inspector@example.test'
        const userId = Number(getDb().prepare("INSERT INTO users(email, role) VALUES (?, 'Admin')").run(email).lastInsertRowid)
        cookie = 'tapflow_token=' + signJwt({ userId, email, role: 'Admin' })
      })
      const settings = async (value: string) => {
        const form = new FormData()
        form.set('network_inspection_enabled', value)
        return (await fetch(`http://localhost:${port}/api/v1/settings`, { method: 'PATCH', headers: { cookie }, body: form })).status
      }
      afterEach(() => {
        getDb().prepare('UPDATE team_settings SET network_inspection_enabled = 0 WHERE id = 1').run()
        vi.restoreAllMocks()
      })
      const subscribe = (browser: WebSocket, sessionId: string, requestId = 'client-1') =>
        browser.send(JSON.stringify({ type: 'network:subscribe', sessionId, requestId }))
      const ready = (agent: WebSocket, sessionId: string, watchId: string) =>
        agent.send(JSON.stringify({ type: 'network:watch-ready', sessionId, watchId }))
      const entry = { id: 'one', startedAt: '2026-12-05T00:00:00Z', method: 'GET', url: 'https://example.org/', requestHeaders: {}, responseHeaders: {} }
      const configuredBuild = (logPath: string | null = 'Library/Caches/tapflow/network.har') => {
        const bundleId = 'com.example.har.' + randomUUID()
        const buildId = insertBuild(bundleId)
        const { app_id: appId } = getDb().prepare('SELECT app_id FROM builds WHERE id = ?').get(buildId) as { app_id: number }
        getDb().prepare("INSERT INTO app_bundle_ids(app_id, bundle_id, platform, ios_har_path) VALUES (?, ?, 'ios', ?)").run(appId, bundleId, logPath)
        return { bundleId, buildId, appId }
      }
      const fixture = async (holderHeaders: Record<string, string>, agentHeaders: Record<string, string> = {}, platform: 'ios' | 'android' = 'ios', capability = 'ios-har-inspection') => {
        const { agent, sessionId } = await register([capability], agentHeaders, 'watcher', platform)
        const browser = await join(sessionId, 'dashboard', holderHeaders)
        const build = configuredBuild()
        await install(agent, browser, sessionId, build.buildId)
        return { agent, browser, sessionId, ...build }
      }

      it('requires a signed-in manual holder and a protected connection for both hops', async () => {
        expect(await settings('true')).toBe(200)
        const untrusted = { 'x-forwarded-for': '192.0.2.1', 'x-forwarded-proto': 'https' }
        for (const [holderHeaders, agentHeaders, reason] of [
          [{}, {}, /sign in/i],
          [{ cookie, ...untrusted }, {}, /protected/i],
          [{ cookie }, untrusted, /protected/i],
        ] as const) {
          const { agent, browser, sessionId } = await fixture(holderHeaders, agentHeaders)
          subscribe(browser, sessionId)
          expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ requestId: 'client-1', message: expect.stringMatching(reason) })
          browser.send(JSON.stringify({ type: 'session:leave', sessionId }))
          await barrier(browser)
          agent.close()
          browser.close()
        }
      })

      it('refuses a view PAT even when its client claims to be a dashboard', async () => {
        await settings('true')
        const { agent, sessionId } = await register(['ios-har-inspection'])
        const raw = `tflw_pat_${randomUUID()}`
        getDb().prepare("INSERT INTO personal_access_tokens (user_id, name, token_hash, scope) SELECT id, ?, ?, 'view' FROM users WHERE email = ?")
          .run('test inspection', hashPat(raw), 'inspector@example.test')
        const remote = vi.spyOn(server as unknown as { remoteAddressOf: () => string }, 'remoteAddressOf').mockReturnValue('192.0.2.2')
        const holder = await join(sessionId, 'dashboard', { authorization: `Bearer ${raw}` })
        remote.mockRestore()
        subscribe(holder, sessionId)
        expect(await waitForType(holder, 'network:inspection-error')).toMatchObject({ message: expect.stringMatching(/sign in/i) })
        agent.close()
        holder.close()
      })

      it('ends a local inspection when its user loses access and refuses to reopen it', async () => {
        await settings('true')
        const email = 'local-inspection@example.test'
        const userId = Number(getDb().prepare("INSERT INTO users(email, role) VALUES (?, 'Viewer')").run(email).lastInsertRowid)
        const userCookie = 'tapflow_token=' + signJwt({ userId, email, role: 'Viewer' })
        const { agent, browser, sessionId } = await fixture({ cookie: userCookie })
        subscribe(browser, sessionId)
        const { watchId } = await waitForType<NetworkWatch>(agent, 'network:watch')
        ready(agent, sessionId, watchId)
        expect(await waitForType(browser, 'network:started')).toMatchObject({ watchId })
        const removed = await fetch(`http://localhost:${port}/api/v1/team/members/${userId}`, { method: 'DELETE', headers: { cookie } })
        expect(removed.ok).toBe(true)
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ watchId, message: expect.stringMatching(/sign in/i) })
        expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId })
        subscribe(browser, sessionId, 'again')
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ requestId: 'again', message: expect.stringMatching(/sign in/i) })
        agent.close()
        browser.close()
      })

      it.each([['android', 'ios-har-inspection'], ['ios', 'network-inspection']] as const)('refuses %s agents advertising %s', async (platform, capability) => {
        await settings('true')
        const { agent, browser, sessionId } = await fixture({ cookie }, {}, platform, capability)
        subscribe(browser, sessionId)
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ message: expect.stringMatching(/iOS HAR/i) })
        agent.close()
        browser.close()
      })

      it('reselects the installed app after another app was launched and then a cached install was requested', async () => {
        await settings('true')
        const { browser, agent, sessionId, buildId, bundleId } = await fixture({ cookie })
        const other = configuredBuild('Documents/other.har')
        browser.send(JSON.stringify({ type: 'app:launch', sessionId, buildId: other.buildId, requestId: 'other' }))
        await waitForType(agent, 'app:launch')
        agent.send(JSON.stringify({ type: 'app:launch-done', sessionId, requestId: 'other' }))
        await waitForType(browser, 'app:launch-done')
        subscribe(browser, sessionId)
        const previous = await waitForType<NetworkWatch>(agent, 'network:watch')
        expect(previous.bundleId).toBe(other.bundleId)
        browser.send(JSON.stringify({ type: 'app:install', sessionId, buildId, keepIfInstalled: true, requestId: 'warm' }))
        expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId: previous.watchId })
        await waitForType(browser, 'app:install-done')
        subscribe(browser, sessionId)
        expect(await waitForType(agent, 'network:watch')).toMatchObject({ bundleId, logPath: 'Library/Caches/tapflow/network.har' })
        agent.close()
        browser.close()
      })

      it('takes only the configured file of the confirmed launch and revokes it when its app changes', async () => {
        await settings('true')
        const { browser, sessionId, agent, bundleId: installed } = await fixture({ cookie })
        // A browser can send extra JSON, but only its session selects a file.
        browser.send(JSON.stringify({ type: 'network:subscribe', sessionId, requestId: 'one', logPath: 'wrong.har', bundleId: 'com.wrong' }))
        const first = await waitForType<NetworkWatch>(agent, 'network:watch')
        expect(first).toMatchObject({ bundleId: installed, logPath: 'Library/Caches/tapflow/network.har' })
        const launch = configuredBuild('Documents/other.har')
        browser.send(JSON.stringify({ type: 'app:launch', sessionId, buildId: launch.buildId, requestId: 'launch' }))
        expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId: first.watchId })
        await waitForType(agent, 'app:launch')
        await waitForType(browser, 'network:inspection-error')
        agent.send(JSON.stringify({ type: 'app:launch-done', sessionId, requestId: 'launch' }))
        await waitForType(browser, 'app:launch-done')
        subscribe(browser, sessionId)
        const next = await waitForType<NetworkWatch>(agent, 'network:watch')
        expect(next).toMatchObject({ bundleId: launch.bundleId, logPath: 'Documents/other.har' })
        const update = await fetch(`http://localhost:${port}/api/v1/apps/${launch.appId}`, {
          method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ ios_har_path: null }),
        })
        expect(update.status).toBe(200)
        expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId: next.watchId })
        await waitForType(browser, 'network:inspection-error')
        subscribe(browser, sessionId)
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ message: expect.stringMatching(/configure|set the/i) })
        agent.close()
        browser.close()
      })

      it('stops watches on an iOS ownership change and keeps the file with the moved bundle', async () => {
        await settings('true')
        const { browser, sessionId, agent, appId, bundleId } = await fixture({ cookie })
        const headers = { cookie, 'content-type': 'application/json' }
        const apps = `http://localhost:${port}/api/v1/apps`
        const add = await fetch(apps, { method: 'POST', headers, body: JSON.stringify({
          name: 'Android side', platform: 'android', bundle_id_key: 'com.android.' + randomUUID(),
        }) })
        expect(add.status).toBe(201)
        const { id: target } = await add.json() as { id: number }
        for (const [operation, body] of [['merge', { fromAppId: appId, platform: 'ios' }], ['split', { platform: 'ios', name: 'Separate' }]] as const) {
          subscribe(browser, sessionId)
          const watch = await waitForType<NetworkWatch>(agent, 'network:watch')
          expect(watch).toMatchObject({ logPath: 'Library/Caches/tapflow/network.har', bundleId })
          ready(agent, sessionId, watch.watchId)
          await waitForType(browser, 'network:started')
          const result = await fetch(`${apps}/${target}/${operation}`, { method: 'POST', headers, body: JSON.stringify(body) })
          expect(result.status).toBe(200)
          expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId: watch.watchId })
          expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ watchId: watch.watchId, message: expect.stringMatching(/configuration changed/i) })
        }
        subscribe(browser, sessionId)
        expect(await waitForType(agent, 'network:watch')).toMatchObject({ logPath: 'Library/Caches/tapflow/network.har', bundleId })
        agent.close()
        browser.close()
      })

      it('refuses the file of another app or an Android build even when the bundle text matches', async () => {
        await settings('true')
        const { browser, sessionId, agent, buildId } = await fixture({ cookie })
        const other = configuredBuild('Documents/other.har')
        const db = getDb()
        db.prepare('UPDATE builds SET app_id = ? WHERE id = ?').run(other.appId, buildId)
        subscribe(browser, sessionId)
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ message: expect.stringMatching(/set the/i) })
        db.prepare("UPDATE builds SET bundle_id = ?, platform = 'android' WHERE id = ?").run(other.bundleId, buildId)
        subscribe(browser, sessionId)
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ message: expect.stringMatching(/set the/i) })
        agent.close()
        browser.close()
      })

      it('waits for the current watch acknowledgement and stops on overflow or revocation', async () => {
        const { agent, sessionId, browser, bundleId: expectedBundle } = await fixture({ cookie })
        subscribe(browser, sessionId)
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ message: expect.stringMatching(/disabled/i) })
        expect(await settings('invalid')).toBe(400)
        expect(await settings('true')).toBe(200)
        const outsider = await open({ cookie })
        subscribe(outsider, sessionId)
        expect(await waitForType(outsider, 'network:inspection-error')).toMatchObject({ message: expect.stringMatching(/holder/i) })
        outsider.close()
        subscribe(browser, sessionId)
        const { watchId, bundleId } = await waitForType<NetworkWatch>(agent, 'network:watch')
        expect(bundleId).toBe(expectedBundle)
        ready(agent, sessionId, 'stale')
        agent.send(JSON.stringify({ type: 'network:entry', sessionId, watchId, entry }))
        await barrier(agent)
        await barrier(browser)
        expect(await waitForTypeOrNull(browser, 'network:started', 0)).toBeNull()
        expect(await waitForTypeOrNull(browser, 'network:entry', 0)).toBeNull()
        ready(agent, sessionId, watchId)
        expect(await waitForType(browser, 'network:started')).toEqual({ type: 'network:started', sessionId, watchId, requestId: 'client-1' })
        agent.send(JSON.stringify({ type: 'network:entry', sessionId, watchId, entry }))
        expect(await waitForType(browser, 'network:entry')).toMatchObject({ watchId, entry })
        const held = (server as unknown as { sessions: { get(id: string): { browserSocket: WebSocket } } }).sessions.get(sessionId).browserSocket
        let queued = 3 * 1024 * 1024
        Object.defineProperty(held, 'bufferedAmount', { get: () => queued })
        agent.send(JSON.stringify({ type: 'network:entry', sessionId, watchId, entry }))
        expect(await waitForType(browser, 'network:entry')).toMatchObject({ watchId, entry })
        queued = 1 << 30
        agent.send(JSON.stringify({ type: 'network:entry', sessionId, watchId, entry }))
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ watchId, message: expect.stringMatching(/incomplete/i) })
        expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId })
        subscribe(browser, sessionId, 'client-2')
        const next = await waitForType<NetworkWatch>(agent, 'network:watch')
        expect(next.watchId).not.toBe(watchId)
        expect(await settings('false')).toBe(200)
        expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId: next.watchId })
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ requestId: 'client-2' })
        agent.close()
        browser.close()
      })

      it('correlates a collector refusal before ready and unwatches on a later unsubscribe', async () => {
        await settings('true')
        const { agent, browser, sessionId } = await fixture({ cookie })
        const { agent: otherAgent } = await register(['ios-har-inspection'], {}, 'other-device-agent')
        subscribe(browser, sessionId)
        const first = await waitForType<NetworkWatch>(agent, 'network:watch')
        ready(otherAgent, sessionId, first.watchId)
        await barrier(otherAgent)
        await barrier(browser)
        // Without the agent binding this would deliver 'started' and the error would name a watch.
        agent.send(JSON.stringify({ type: 'network:inspection-error', sessionId, watchId: first.watchId, message: 'Collector unavailable' }))
        expect(await waitForType(browser, 'network:inspection-error')).toEqual({
          type: 'network:inspection-error', sessionId, requestId: 'client-1', message: 'Collector unavailable',
        })
        expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId: first.watchId })

        subscribe(browser, sessionId, 'retry')
        const next = await waitForType<NetworkWatch>(agent, 'network:watch')
        ready(agent, sessionId, next.watchId)
        expect(await waitForType(browser, 'network:started')).toMatchObject({ watchId: next.watchId, requestId: 'retry' })
        browser.send(JSON.stringify({ type: 'network:unsubscribe', sessionId }))
        expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId: next.watchId })
        expect(await waitForType(browser, 'network:stopped')).toMatchObject({ watchId: next.watchId })
        otherAgent.close()
        agent.close()
        browser.close()
      })

      it('expires a pending iOS HAR watch after 10 seconds and ignores late acknowledgements', async () => {
        await settings('true')
        const { agent, browser, sessionId } = await fixture({ cookie })
        // Hold only the inspection deadline. Socket round trips and the heartbeat stay on real time.
        let expire: (() => void) | undefined
        const schedule = vi.spyOn(systemTimerScheduler, 'schedule').mockImplementation((callback, delay) => {
          expect(delay).toBe(10_000)
          expire = callback
          return setTimeout(() => {}, 60_000).unref()
        })
        subscribe(browser, sessionId)
        const { watchId } = await waitForType<NetworkWatch>(agent, 'network:watch')
        expect(schedule).toHaveBeenCalledTimes(1)
        expire!()
        expect(await waitForType(browser, 'network:inspection-error')).toMatchObject({ requestId: 'client-1', message: expect.stringMatching(/timed out/i) })
        expect(await waitForType(agent, 'network:unwatch')).toMatchObject({ watchId })
        ready(agent, sessionId, watchId)
        await barrier(agent)
        await barrier(browser)
        expect(await waitForTypeOrNull(browser, 'network:started', 0)).toBeNull()
        agent.close()
        browser.close()
      })
    })

    it('says it takes watches, and watches the installed app for a dashboard holder', async () => {
      const { agent, sessionId, features } = await register()
      expect(features).toContain('app-log-watch')
      const browser = await join(sessionId)
      const watch = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      await install(agent, browser, sessionId)
      const { watchId, bundleId } = await watch
      expect(bundleId).toBe('com.example.logs')

      agent.send(JSON.stringify({ type: 'app:log:run', sessionId, watchId, event: 'started', pid: 4521 }))
      expect(await waitForType(browser, 'app:log:run')).toEqual({ type: 'app:log:run', sessionId, watchId, event: 'started', pid: 4521 })
      agent.send(JSON.stringify({ type: 'app:log', sessionId, watchId, text: 'hello\n' }))
      expect(await waitForType(browser, 'app:log')).toEqual({ type: 'app:log', sessionId, watchId, text: 'hello\n' })

      // Another watch's output, from before an install changed it or from a confused agent, is not this one's.
      agent.send(JSON.stringify({ type: 'app:log', sessionId, watchId: 'stale', text: 'old\n' }))
      agent.send(JSON.stringify({ type: 'app:log:run', sessionId, watchId: 'stale', event: 'exited', pid: 1 }))
      await barrier(agent)
      await barrier(browser)
      expect(await waitForTypeOrNull(browser, 'app:log', 0)).toBeNull()
      expect(await waitForTypeOrNull(browser, 'app:log:run', 0)).toBeNull()
      agent.close(); browser.close()
    })

    it('sends the same watch again on a warm ready, since a restarted agent has lost it', async () => {
      const { agent, sessionId } = await register()
      const browser = await join(sessionId)
      const first = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      await install(agent, browser, sessionId)
      const { watchId } = await first
      const again = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      agent.send(JSON.stringify({ type: 'device:ready', sessionId, payload: { cold: false } }))
      expect((await again).watchId).toBe(watchId)
      agent.close(); browser.close()
    })

    it('does not watch for an MCP holder: CI streams nothing, and a borrowed session is not its person\'s logs', async () => {
      const { agent, sessionId } = await register()
      const browser = await join(sessionId, 'mcp')
      await install(agent, browser, sessionId)
      await barrier(agent)
      expect(await waitForTypeOrNull(agent, 'app:logs:watch', 0)).toBeNull()
      agent.close(); browser.close()
    })

    it('does not watch for an agent without the capability, which keeps the per-launch stream', async () => {
      const { agent, sessionId } = await register(['app-logs'])
      const browser = await join(sessionId)
      await install(agent, browser, sessionId)
      await barrier(agent)
      expect(await waitForTypeOrNull(agent, 'app:logs:watch', 0)).toBeNull()
      agent.close(); browser.close()
    })

    it('watches before a Launch when nothing installed through this relay named the app', async () => {
      const { agent, sessionId } = await register()
      const browser = await join(sessionId)
      const buildId = insertBuild()
      const order: string[] = []
      agent.on('message', (data) => {
        const type = (JSON.parse(String(data)) as { type: string }).type
        if (type === 'app:logs:watch' || type === 'app:launch') order.push(type)
      })
      const launched = waitForType(agent, 'app:launch')
      browser.send(JSON.stringify({ type: 'app:launch', requestId: 'launch-1', sessionId, buildId }))
      await launched
      expect(order).toEqual(['app:logs:watch', 'app:launch'])
      agent.close(); browser.close()
    })

    it('keeps the watch over a cold boot, which clears the install record but not the app the agent watches', async () => {
      const { agent, sessionId } = await register()
      const browser = await join(sessionId)
      const first = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      await install(agent, browser, sessionId)
      const { watchId } = await first
      const again = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      agent.send(JSON.stringify({ type: 'device:ready', sessionId, payload: { cold: true } }))
      expect((await again).watchId).toBe(watchId)
      expect(await waitForTypeOrNull(agent, 'app:logs:unwatch', 0)).toBeNull()
      agent.close(); browser.close()
    })

    it('ends the watch while an MCP client borrows the device, sends it nothing, and watches again for the person', async () => {
      const { agent, sessionId } = await register()
      const person = await join(sessionId)
      const first = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      await install(agent, person, sessionId)
      const { watchId } = await first
      person.close()
      await barrier(agent)
      const unwatch = waitForType<AppLogsUnwatch>(agent, 'app:logs:unwatch')
      const mcp = await join(sessionId, 'mcp')
      expect((await unwatch).watchId).toBe(watchId)
      agent.send(JSON.stringify({ type: 'app:log', sessionId, watchId, text: 'private\n' }))
      agent.send(JSON.stringify({ type: 'app:log:run', sessionId, watchId, event: 'started', pid: 1 }))
      await barrier(agent)
      await barrier(mcp)
      expect(await waitForTypeOrNull(mcp, 'app:log', 0)).toBeNull()
      expect(await waitForTypeOrNull(mcp, 'app:log:run', 0)).toBeNull()
      mcp.send(JSON.stringify({ type: 'session:leave', sessionId }))
      await barrier(mcp)
      const again = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      const back = await join(sessionId)
      expect((await again).watchId).not.toBe(watchId)
      agent.close(); mcp.close(); back.close()
    })

    it('drops text for a full socket but never a run boundary', async () => {
      const { agent, sessionId } = await register()
      const browser = await join(sessionId)
      const watch = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      await install(agent, browser, sessionId)
      const { watchId } = await watch
      const held = (server as unknown as { sessions: { get(id: string): { browserSocket: WebSocket } } }).sessions.get(sessionId).browserSocket
      Object.defineProperty(held, 'bufferedAmount', { get: () => 1 << 30 })
      agent.send(JSON.stringify({ type: 'app:log', sessionId, watchId, text: 'dropped\n' }))
      agent.send(JSON.stringify({ type: 'app:log:run', sessionId, watchId, event: 'exited', pid: 7 }))
      expect(await waitForType(browser, 'app:log:run')).toMatchObject({ event: 'exited', pid: 7 })
      expect(await waitForTypeOrNull(browser, 'app:log', 0)).toBeNull()
      agent.close(); browser.close()
    })

    it('starts no watch for an install that finishes after its person left', async () => {
      const { agent, sessionId } = await register()
      const browser = await join(sessionId)
      const buildId = insertBuild()
      const forwarded = waitForType(agent, 'app:install')
      browser.send(JSON.stringify({ type: 'app:install', requestId: 'install-1', sessionId, buildId }))
      await forwarded
      browser.send(JSON.stringify({ type: 'session:leave', sessionId }))
      await barrier(browser)
      agent.send(JSON.stringify({ type: 'app:install-done', requestId: 'install-1', sessionId }))
      await barrier(agent)
      expect(await waitForTypeOrNull(agent, 'app:logs:watch', 0)).toBeNull()
      agent.close(); browser.close()
    })

    it('keeps watching the app a Launch chose when the person joins again', async () => {
      const { agent, sessionId } = await register()
      const browser = await join(sessionId)
      const first = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      await install(agent, browser, sessionId)
      expect((await first).bundleId).toBe('com.example.logs')
      const other = insertBuild('com.example.other')
      const moved = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      browser.send(JSON.stringify({ type: 'app:launch', requestId: 'launch-b', sessionId, buildId: other }))
      expect((await moved).bundleId).toBe('com.example.other')
      browser.send(JSON.stringify({ type: 'session:start', sessionId, clientKind: 'dashboard' }))
      await waitForType(browser, 'session:joined')
      const again = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      agent.send(JSON.stringify({ type: 'device:ready', sessionId, payload: { cold: false } }))
      expect((await again).bundleId).toBe('com.example.other')
      agent.close(); browser.close()
    })

    it('does not take a reused build id for the app on the device', async () => {
      const { agent, sessionId } = await register()
      const browser = await join(sessionId)
      const first = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      const buildId = await install(agent, browser, sessionId)
      await first
      // The build was deleted and its id handed to another upload.
      getDb().prepare(`UPDATE builds SET bundle_id = 'com.example.other', file_path = '/elsewhere.zip' WHERE id = ?`).run(buildId)
      browser.send(JSON.stringify({ type: 'session:leave', sessionId }))
      await barrier(browser)
      const back = await join(sessionId)
      await barrier(agent)
      expect(await waitForTypeOrNull(agent, 'app:logs:watch', 0)).toBeNull()
      agent.close(); browser.close(); back.close()
    })

    it('ends the watch when the session ends', async () => {
      const { agent, sessionId } = await register()
      const browser = await join(sessionId)
      const watch = waitForType<AppLogsWatch>(agent, 'app:logs:watch')
      await install(agent, browser, sessionId)
      const { watchId } = await watch
      const unwatch = waitForType<AppLogsUnwatch>(agent, 'app:logs:unwatch')
      browser.send(JSON.stringify({ type: 'session:end', sessionId }))
      expect((await unwatch).watchId).toBe(watchId)
      agent.close(); browser.close()
    })
  })
})

