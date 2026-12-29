import { Beef, P2PKH, Transaction, Utils, type KeyDeriver, type WalletProtocol } from '@bsv/sdk'

const BRC29_PROTOCOL_ID: WalletProtocol = [2, '3241645161d8']
const PAYMENT_WINDOW_MS = 30_000

export interface ChainTracker {
  isValidRootForHeight(merkleRoot: string, height: number): Promise<boolean>
  currentHeight(): Promise<number>
}

export interface ParsedPayment {
  sender: string
  nonce: string
  time: string
  suffix: string
  vout: number
  beef: number[]
  txid: string
  tx: Transaction
  satoshis: number
}

export type VerifyFailure = { ok: false; reason: string }
export type VerifySuccess = { ok: true; payment: ParsedPayment }
export type VerifyResult = VerifyFailure | VerifySuccess

function header(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const value = headers[name]
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

function paymentTransaction(beef: Beef): Transaction | undefined {
  if (beef.atomicTxid) {
    const atomic = beef.findTxid(beef.atomicTxid)?.tx
    if (atomic) return atomic
  }
  return beef.txs.at(-1)?.tx
}

export function parsePayment(
  headers: Record<string, string | string[] | undefined>,
  requiredSats: number,
  now = Date.now()
): VerifyResult {
  const sender = header(headers, 'x-bsv-sender')
  const beefHeader = header(headers, 'x-bsv-beef')
  const nonce = header(headers, 'x-bsv-nonce')
  const time = header(headers, 'x-bsv-time')
  const voutHeader = header(headers, 'x-bsv-vout')
  if (!sender || !beefHeader || !nonce || !time || !voutHeader) {
    return { ok: false, reason: 'missing payment headers' }
  }
  if (!/^(02|03)[0-9a-fA-F]{64}$/.test(sender)) {
    return { ok: false, reason: 'sender is not a compressed public key' }
  }
  const timestamp = Number(time)
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > PAYMENT_WINDOW_MS) {
    return { ok: false, reason: 'payment timestamp is outside the 30s window' }
  }
  const vout = Number(voutHeader)
  if (!Number.isInteger(vout) || vout < 0) {
    return { ok: false, reason: 'payment output index is invalid' }
  }

  let beefBytes: number[]
  let beef: Beef
  try {
    beefBytes = Utils.toArray(beefHeader, 'base64')
    beef = Beef.fromBinary(beefBytes)
  } catch {
    return { ok: false, reason: 'payment transaction could not be parsed' }
  }
  const tx = paymentTransaction(beef)
  if (!tx) return { ok: false, reason: 'payment transaction is missing from the BEEF' }
  const output = tx.outputs[vout]
  if (output?.satoshis === undefined || output.satoshis < requiredSats) {
    return { ok: false, reason: 'payment output is below the article price' }
  }
  return {
    ok: true,
    payment: {
      sender,
      nonce,
      time,
      suffix: Buffer.from(time, 'utf8').toString('base64'),
      vout,
      beef: beefBytes,
      txid: tx.id('hex'),
      tx,
      satoshis: output.satoshis
    }
  }
}

export function outputPaysServer(payment: ParsedPayment, keyDeriver: KeyDeriver): boolean {
  const keyId = `${payment.nonce} ${payment.suffix}`
  const expected = new P2PKH().lock(
    keyDeriver.derivePrivateKey(BRC29_PROTOCOL_ID, keyId, payment.sender).toAddress()
  ).toHex()
  return payment.tx.outputs[payment.vout]?.lockingScript.toHex() === expected
}

export async function proofsAndScriptsHold(
  payment: ParsedPayment,
  beefBytes: number[],
  chainTracker: ChainTracker
): Promise<string | undefined> {
  let beef: Beef
  try {
    beef = Beef.fromBinary(beefBytes)
  } catch {
    return 'payment transaction could not be parsed'
  }
  const subject = beef.atomicTxid ?? beef.txs.at(-1)?.tx?.id('hex')
  if (subject !== payment.txid) return 'payment transaction is not the BEEF subject'
  const tx = beef.findAtomicTransaction(payment.txid)
  if (!tx) return 'payment transaction is missing from the BEEF'
  try {
    const scriptsOk = await tx.verify('scripts only')
    if (!scriptsOk) return 'payment scripts did not verify'
  } catch {
    return 'payment scripts did not verify'
  }
  try {
    const proofsOk = await beef.verify(chainTracker, false)
    if (!proofsOk) return 'payment merkle proofs did not verify'
  } catch {
    return 'payment merkle proofs did not verify'
  }
  return undefined
}
