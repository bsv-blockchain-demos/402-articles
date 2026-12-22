import type { WalletInterface } from '@bsv/sdk'
import type { ParsedPayment } from './verify.js'

const RETRIES = 3
const RETRY_DELAY_MS = 2_000
const HOLD_MS = 24 * 60 * 60 * 1000

export interface BroadcastEvent {
  kind: 'broadcast'
  txid: string
  sender: string
  result: 'accepted' | 'double-spend' | 'failed'
  ms: number
  attempt: number
}

export interface Settlement {
  mustConfirm(sender: string): boolean
  settle(wallet: WalletInterface, payment: ParsedPayment, path: string): Promise<{ ok: boolean; doubleSpend: boolean }>
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function isDoubleSpend(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const results = (error as { reviewActionResults?: unknown }).reviewActionResults
  if (!Array.isArray(results)) return false
  return results.some(result => {
    if (result === null || typeof result !== 'object') return false
    const status = (result as { status?: unknown }).status
    return status === 'doubleSpend' || status === 'DOUBLE_SPEND_ATTEMPTED'
  })
}

/**
 * Records a payment in the server wallet and broadcasts it.
 * Callers that already served the article treat a later double-spend as a
 * signal to hold that sender's next purchase until broadcast succeeds.
 */
export function createSettlement(onEvent: (event: BroadcastEvent) => void): Settlement {
  const heldUntil = new Map<string, number>()

  return {
    mustConfirm(sender) {
      const until = heldUntil.get(sender)
      if (until === undefined) return false
      if (until <= Date.now()) {
        heldUntil.delete(sender)
        return false
      }
      return true
    },
    async settle(wallet, payment, path) {
      const started = performance.now()
      const args = {
        tx: payment.beef,
        outputs: [{
          outputIndex: payment.vout,
          protocol: 'wallet payment' as const,
          paymentRemittance: {
            derivationPrefix: payment.nonce,
            derivationSuffix: payment.suffix,
            senderIdentityKey: payment.sender
          }
        }],
        description: `Payment for ${path}`.slice(0, 50)
      }
      let lastError: unknown
      for (let attempt = 1; attempt <= RETRIES; attempt++) {
        try {
          await wallet.internalizeAction(args)
          heldUntil.delete(payment.sender)
          onEvent({
            kind: 'broadcast',
            txid: payment.txid,
            sender: payment.sender,
            result: 'accepted',
            ms: performance.now() - started,
            attempt
          })
          return { ok: true, doubleSpend: false }
        } catch (error) {
          lastError = error
          if (isDoubleSpend(error)) {
            heldUntil.set(payment.sender, Date.now() + HOLD_MS)
            onEvent({
              kind: 'broadcast',
              txid: payment.txid,
              sender: payment.sender,
              result: 'double-spend',
              ms: performance.now() - started,
              attempt
            })
            return { ok: false, doubleSpend: true }
          }
          if (attempt < RETRIES) await delay(RETRY_DELAY_MS)
        }
      }
      onEvent({
        kind: 'broadcast',
        txid: payment.txid,
        sender: payment.sender,
        result: 'failed',
        ms: performance.now() - started,
        attempt: RETRIES
      })
      console.error('Payment broadcast failed', {
        txid: payment.txid,
        sender: payment.sender,
        error: lastError instanceof Error ? lastError.name : 'unknown'
      })
      return { ok: false, doubleSpend: false }
    }
  }
}
