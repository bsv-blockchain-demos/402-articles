import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { describe, it } from 'node:test'
import express from 'express'
import { Beef } from '@bsv/sdk'
import { Services } from '@bsv/wallet-toolbox'
import { createPaymentMiddleware } from '@bsv/402-pay/server'
import { createApp } from '../src/server.js'
import type { BroadcastEvent } from '../src/payment/settle.js'
import {
  paymentHeaders,
  paymentKeys,
  permissiveTracker,
  serverWallet,
  startArc
} from './support/paid-fixture.js'

const require = createRequire(import.meta.url)
const { ServiceCollection } = require('@bsv/wallet-toolbox/out/src/services/ServiceCollection.js') as {
  ServiceCollection: new (name: string) => {
    add(service: { name: string; service: (...args: unknown[]) => Promise<unknown> }): unknown
  }
}

const ARTICLE = '/articles/chronicle-activates'

function articlePrice(slug: string): number {
  const text = readFileSync(new URL(`../content/${slug}.md`, import.meta.url), 'utf8')
  const match = text.match(/^price:\s*(\d+)\s*$/m)
  if (!match) throw new Error(`No price in ${slug}`)
  return Number(match[1])
}

const PRICE = articlePrice('chronicle-activates')

async function listen(app: express.Express): Promise<{ server: Server; url: string }> {
  const server = await new Promise<Server>(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
  })
  server.unref()
  const address = server.address() as AddressInfo
  return { server, url: `http://127.0.0.1:${address.port}${ARTICLE}` }
}

async function close(server: Server | undefined): Promise<void> {
  if (!server?.listening) return
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}

describe('paid article timing', () => {
  it('releases the article before a slow broadcaster answers, and the old middleware does not', async () => {
    const delayMs = 1200
    const arc = await startArc(delayMs)
    const keys = paymentKeys()
    const broadcasts: BroadcastEvent[] = []
    const wallet = serverWallet(keys.server, async args => {
      const beef = Beef.fromBinary(args.tx)
      const txid = beef.atomicTxid ?? beef.txs.at(-1)?.txid ?? ''
      const { ARC } = require('@bsv/wallet-toolbox/out/src/services/providers/ARC.js') as {
        ARC: new (url: string, config: object, name: string) => {
          postBeef(beef: Beef, txids: string[]): Promise<{ status: string; txidResults: Array<{ doubleSpend?: boolean; status: string; txid: string }> }>
        }
      }
      const posted = await new ARC(arc.url, {}, 'test-arc').postBeef(beef, [txid])
      if (posted.status !== 'success' || posted.txidResults.some(result => result.doubleSpend || result.status !== 'success')) {
        const error = new Error('broadcast rejected') as Error & {
          reviewActionResults: Array<{ status: string; txid: string }>
        }
        error.reviewActionResults = posted.txidResults.map(result => ({
          status: result.doubleSpend ? 'doubleSpend' : 'failed',
          txid: result.txid
        }))
        throw error
      }
      return { accepted: true, isMerge: false }
    })

    const blocking = express()
    blocking.get(ARTICLE, createPaymentMiddleware({
      wallet: wallet.wallet,
      calculatePrice: () => PRICE
    }), (_req, res) => {
      res.type('html').send('Original Protocol')
    })
    let beforeServer: Awaited<ReturnType<typeof listen>> | undefined
    let afterListening: Awaited<ReturnType<typeof listen>> | undefined
    try {
      beforeServer = await listen(blocking)
      const beforeHeaders = await paymentHeaders({ ...keys, price: PRICE })
      const beforeStarted = performance.now()
      const beforePaid = await fetch(beforeServer.url, { headers: beforeHeaders })
      const beforeMs = performance.now() - beforeStarted
      const beforeBody = await beforePaid.text()

      const afterServer = await createApp({
        makeWallet: async () => wallet,
        chainTracker: permissiveTracker(),
        onPaymentEvent: event => {
          if (event.kind === 'broadcast') broadcasts.push(event)
        }
      })
      afterListening = await listen(afterServer.app)
      const afterHeaders = await paymentHeaders({ ...keys, price: PRICE })
      const afterStarted = performance.now()
      const afterPaid = await fetch(afterListening.url, { headers: afterHeaders })
      const afterMs = performance.now() - afterStarted
      const afterBody = await afterPaid.text()
      const trace = afterPaid.headers.get('x-bsv-payment-trace') ?? ''
      const broadcast = await waitForBroadcast(broadcasts)

      assert.equal(beforePaid.status, 200)
      assert.match(beforeBody, /Original Protocol/)
      assert.ok(beforeMs >= delayMs, `blocking middleware returned in ${beforeMs}ms`)
      assert.equal(afterPaid.status, 200)
      assert.match(afterBody, /Original Protocol/)
      assert.match(trace, /^released;/)
      assert.ok(afterMs < delayMs / 2, `fast middleware returned in ${afterMs}ms`)
      assert.equal(broadcast.result, 'accepted')
      assert.ok(broadcast.ms >= delayMs)
      console.log(JSON.stringify({
        benchmark: 'article-release',
        articlePriceSats: PRICE,
        broadcasterDelayMs: delayMs,
        beforeBlockingMiddlewareMs: Math.round(beforeMs),
        afterLocalVerifyMs: Math.round(afterMs),
        backgroundBroadcastMs: Math.round(broadcast.ms),
        trace
      }))
    } finally {
      await close(beforeServer?.server)
      await close(afterListening?.server)
      await arc.close()
    }
  })

  it('refuses a payment that does not pay the derived key or whose script does not verify', async () => {
    const arc = await startArc(50)
    const keys = paymentKeys()
    let broadcasts = 0
    const wallet = serverWallet(keys.server, async () => {
      broadcasts += 1
      return { accepted: true, isMerge: false }
    })
    const { app } = await createApp({
      makeWallet: async () => wallet,
      chainTracker: permissiveTracker()
    })
    const listening = await listen(app)
    try {
      const callsBefore = arc.calls
      const wrongOutput = await fetch(listening.url, {
        headers: await paymentHeaders({ ...keys, price: PRICE, wrongOutput: true })
      })
      const corrupt = await fetch(listening.url, {
        headers: await paymentHeaders({ ...keys, price: PRICE, corruptUnlock: true })
      })
      assert.equal(wrongOutput.status, 402)
      assert.equal(corrupt.status, 402)
      assert.equal(await wrongOutput.text(), '')
      assert.equal(broadcasts, 0)
      assert.equal(arc.calls, callsBefore)
    } finally {
      await close(listening.server)
      await arc.close()
    }
  })

  it('serves one article per transaction and holds a sender after a double-spend', async () => {
    const delayMs = 400
    const arc = await startArc(delayMs)
    const keys = paymentKeys()
    const broadcasts: BroadcastEvent[] = []
    const wallet = serverWallet(keys.server, async () => {
      const { ARC } = require('@bsv/wallet-toolbox/out/src/services/providers/ARC.js') as {
        ARC: new (url: string, config: object, name: string) => {
          postBeef(beef: Beef, txids: string[]): Promise<{ status: string; txidResults: Array<{ doubleSpend?: boolean; status: string; txid: string }> }>
        }
      }
      const posted = await new ARC(arc.url, {}, 'test-arc').postBeef(new Beef(), ['cd'.repeat(32)])
      if (posted.txidResults.some(result => result.doubleSpend) || posted.status !== 'success') {
        const error = new Error('double spend') as Error & { reviewActionResults: Array<{ status: string; txid: string }> }
        error.reviewActionResults = [{ status: 'doubleSpend', txid: 'cd'.repeat(32) }]
        throw error
      }
      return { accepted: true, isMerge: false }
    })
    arc.setMode('double-spend')
    const { app } = await createApp({
      makeWallet: async () => wallet,
      chainTracker: permissiveTracker(),
      onPaymentEvent: event => {
        if (event.kind === 'broadcast') broadcasts.push(event)
      }
    })
    const listening = await listen(app)
    try {
      const firstHeaders = await paymentHeaders({ ...keys, price: PRICE })
      const first = await fetch(listening.url, { headers: firstHeaders })
      assert.equal(first.status, 200)
      const firstBroadcast = await waitForBroadcast(broadcasts)
      assert.equal(firstBroadcast.result, 'double-spend')

      const replay = await fetch(listening.url, { headers: firstHeaders })
      assert.equal(replay.status, 402)
      assert.match(replay.headers.get('x-bsv-payment-trace') ?? '', /already-used/)

      const secondStarted = performance.now()
      const second = await fetch(listening.url, {
        headers: await paymentHeaders({ ...keys, price: PRICE })
      })
      const secondMs = performance.now() - secondStarted
      assert.equal(second.status, 402)
      assert.match(second.headers.get('x-bsv-payment-trace') ?? '', /double-spend/)
      assert.ok(secondMs >= delayMs, `held sender returned in ${secondMs}ms`)
    } finally {
      await close(listening.server)
      await arc.close()
    }
  })

  it('stops waiting on a silent broadcaster at the wallet-toolbox soft timeout', { timeout: 20_000 }, async () => {
    const hanging = http.createServer((_req, res) => {
      res.writeHead(200)
    })
    await new Promise<void>(resolve => hanging.listen(0, '127.0.0.1', () => resolve()))
    hanging.unref()
    const address = hanging.address() as AddressInfo
    const pending = new AbortController()
    try {
      const services = new Services('main')
      const collection = new ServiceCollection('postBeef')
      collection.add({
        name: 'hang',
        service: async () => {
          await fetch(`http://127.0.0.1:${address.port}/v1/tx`, {
            method: 'POST',
            body: '{}',
            signal: pending.signal
          })
          return { name: 'hang', status: 'success', txidResults: [] }
        }
      })
      services.postBeefServices = collection as typeof services.postBeefServices
      const started = performance.now()
      const results = await services.postBeef(new Beef(), ['ab'.repeat(32)])
      const elapsed = performance.now() - started
      assert.equal(results[0]?.status, 'error')
      assert.ok(elapsed >= 4_800 && elapsed < 7_000, `soft timeout returned in ${elapsed}ms`)
      console.log(JSON.stringify({
        benchmark: 'postBeef-soft-timeout',
        elapsedMs: Math.round(elapsed),
        configuredSoftTimeoutMs: services.postBeefUntilSuccessSoftTimeoutMs
      }))
    } finally {
      pending.abort()
      hanging.closeAllConnections?.()
      if (hanging.listening) {
        await new Promise<void>((resolve, reject) => hanging.close(error => error ? reject(error) : resolve()))
      }
    }
  })
})

async function waitForBroadcast(events: BroadcastEvent[]): Promise<BroadcastEvent> {
  const started = Date.now()
  while (Date.now() - started < 10_000) {
    const found = events.find(event => event.kind === 'broadcast')
    if (found) return found
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('broadcast did not finish')
}
