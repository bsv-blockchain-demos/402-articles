import { RequestHandler } from 'express'
import { getWallet, makeWallet as defaultMakeWallet, ServerWallet } from '../wallet.js'
import type { Article } from '../content/types.js'
import { stageClock, traceHeader } from '../payment/clock.js'
import { createSettlement, type BroadcastEvent, type Settlement } from '../payment/settle.js'
import {
  outputPaysServer,
  parsePayment,
  proofsAndScriptsHold,
  type ChainTracker,
  type ParsedPayment
} from '../payment/verify.js'

export function slugFromArticlePath(requestPath: string): string {
  const match = requestPath.match(/\/articles\/([^/]+)\/?$/)
  if (!match) return ''
  try {
    return decodeURIComponent(match[1])
  } catch {
    return ''
  }
}

export interface PaymentEvent {
  kind: 'challenge' | 'released' | 'rejected'
  path: string
  stages: Record<string, number>
  txid?: string
  reason?: string
  held?: boolean
}

type PaymentNotice = PaymentEvent | BroadcastEvent

const replayed = new Map<string, number>()

function claimReplay(txid: string, now = Date.now()): boolean {
  for (const [claimed, expires] of replayed) {
    if (expires <= now) replayed.delete(claimed)
  }
  if (replayed.has(txid)) return false
  replayed.set(txid, now + 30_000)
  return true
}

export function releaseReplay(txid: string): void {
  replayed.delete(txid)
}

function cachingTracker(load: () => Promise<ChainTracker>): ChainTracker {
  let inner: ChainTracker | undefined
  const roots = new Map<number, string>()
  return {
    async currentHeight() {
      inner ??= await load()
      return inner.currentHeight()
    },
    async isValidRootForHeight(root, height) {
      const cached = roots.get(height)
      if (cached !== undefined) return cached === root
      inner ??= await load()
      const ok = await inner.isValidRootForHeight(root, height)
      if (ok) roots.set(height, root)
      return ok
    }
  }
}

function send402(res: { status(code: number): { set(headers: Record<string, string>): { end(): void } } }, serverKey: string, sats: number, trace?: string): void {
  const headers: Record<string, string> = {
    'x-bsv-sats': String(sats),
    'x-bsv-server': serverKey
  }
  if (trace) headers['x-bsv-payment-trace'] = trace
  res.status(402).set(headers).end()
}

export function createBsvPaymentMiddleware(deps: {
  getArticle: (slug: string) => Article | undefined
  makeWallet?: () => Promise<ServerWallet>
  chainTracker?: ChainTracker
  onPaymentEvent?: (event: PaymentNotice) => void
  settlement?: Settlement
}): { handler: RequestHandler; getIdentityKey: () => string } {
  const makeWallet = deps.makeWallet ?? defaultMakeWallet
  const notify = deps.onPaymentEvent ?? (() => undefined)
  const settlement = deps.settlement ?? createSettlement(event => {
    notify(event)
    console.log(JSON.stringify({ payment: event }))
  })
  let identityKey = ''
  let serverKey = ''
  let walletPromise: Promise<ServerWallet> | null = null
  let tracker: ChainTracker | undefined = deps.chainTracker

  const loadWallet = (): Promise<ServerWallet> => {
    if (!walletPromise) {
      walletPromise = makeWallet().then(wallet => {
        identityKey = wallet.identityKey || identityKey
        return wallet
      }).catch(error => {
        walletPromise = null
        throw error
      })
    }
    return walletPromise
  }

  async function chainTrackerFor(wallet: ServerWallet): Promise<ChainTracker> {
    if (tracker) return tracker
    if (!wallet.services) throw new Error('Wallet services are required to verify payment proofs')
    const services = wallet.services
    tracker = cachingTracker(() => services.getChainTracker())
    return tracker
  }

  async function reject(
    res: Parameters<RequestHandler>[1],
    path: string,
    sats: number,
    clock: ReturnType<typeof stageClock>,
    reason: string,
    txid?: string
  ): Promise<void> {
    const stages = clock.durations()
    notify({ kind: 'rejected', path, stages, reason, txid })
    console.log(JSON.stringify({ payment: { kind: 'rejected', path, reason, txid, stages } }))
    send402(res, serverKey, sats, traceHeader('rejected', stages, reason))
  }

  return {
    getIdentityKey: () => identityKey || getWallet()?.identityKey || '',
    handler: async (req, res, next) => {
      const clock = stageClock()
      try {
        const loaded = await loadWallet()
        if (!serverKey) {
          const { publicKey } = await loaded.wallet.getPublicKey({ identityKey: true })
          serverKey = publicKey
          identityKey = loaded.identityKey || publicKey
        }
        clock.mark('identity')

        const price = deps.getArticle(slugFromArticlePath(req.path))?.price
        if (!price) return next()
        if (!req.headers['x-bsv-beef']) {
          clock.mark('challenge')
          const stages = clock.durations()
          notify({ kind: 'challenge', path: req.path, stages })
          send402(res, serverKey, price)
          return
        }

        const parsed = parsePayment(req.headers, price)
        clock.mark('parse')
        if (!parsed.ok) {
          await reject(res, req.path, price, clock, parsed.reason)
          return
        }
        const payment = parsed.payment
        if (!loaded.keyDeriver || !outputPaysServer(payment, loaded.keyDeriver)) {
          await reject(res, req.path, price, clock, 'payment is not locked to the derived server key', payment.txid)
          return
        }
        clock.mark('output')

        const proofError = await proofsAndScriptsHold(payment, payment.beef, await chainTrackerFor(loaded))
        clock.mark('verify')
        if (proofError) {
          await reject(res, req.path, price, clock, proofError, payment.txid)
          return
        }
        if (!claimReplay(payment.txid)) {
          await reject(res, req.path, price, clock, 'payment transaction was already used', payment.txid)
          return
        }

        const held = settlement.mustConfirm(payment.sender)
        if (held) {
          const settled = await settlement.settle(loaded.wallet, payment, req.path)
          clock.mark('broadcast')
          if (!settled.ok) {
            if (!settled.doubleSpend) releaseReplay(payment.txid)
            await reject(
              res,
              req.path,
              price,
              clock,
              settled.doubleSpend ? 'broadcaster reported a double spend' : 'broadcaster did not accept the payment',
              payment.txid
            )
            return
          }
        } else {
          void settlement.settle(loaded.wallet, payment, req.path)
        }

        const stages = clock.durations()
        res.set('x-bsv-payment-trace', traceHeader(held ? 'released-after-broadcast' : 'released', stages))
        notify({ kind: 'released', path: req.path, stages, txid: payment.txid, held })
        console.log(JSON.stringify({
          payment: { kind: 'released', path: req.path, txid: payment.txid, held, stages }
        }))
        next()
      } catch (error) {
        next(error)
      }
    }
  }
}

export type { ParsedPayment }
