import { Beef, KeyDeriver, MerklePath, P2PKH, PrivateKey, Script, Transaction, Utils, type WalletInterface, type WalletProtocol } from '@bsv/sdk'
import { createRequire } from 'node:module'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ChainTracker } from '../../src/payment/verify.js'
import type { ServerWallet } from '../../src/wallet.js'

const require = createRequire(import.meta.url)
const { ARC } = require('@bsv/wallet-toolbox/out/src/services/providers/ARC.js') as {
  ARC: new (url: string, config: object, name: string) => {
    postBeef(beef: Beef, txids: string[]): Promise<{
      status: string
      txidResults: Array<{ txid: string; status: string; doubleSpend?: boolean }>
    }>
  }
}

const HEIGHT = 800_000

export function paymentKeys(): { sender: KeyDeriver; server: KeyDeriver } {
  return {
    sender: new KeyDeriver(PrivateKey.fromRandom()),
    server: new KeyDeriver(PrivateKey.fromRandom())
  }
}

export async function paymentHeaders(input: {
  sender: KeyDeriver
  server: KeyDeriver
  price: number
  time?: string
  nonce?: string
  corruptUnlock?: boolean
  wrongOutput?: boolean
}): Promise<Record<string, string>> {
  const time = input.time ?? String(Date.now())
  const nonce = input.nonce ?? Utils.toBase64(Utils.toArray(`nonce-${time}-${Math.random()}`))
  const suffix = Buffer.from(time, 'utf8').toString('base64')
  const derived = input.sender.derivePublicKey(
    [2, '3241645161d8'],
    `${nonce} ${suffix}`,
    input.server.identityKey
  )
  const parent = new Transaction()
  parent.addInput({
    sourceTXID: '11'.repeat(32),
    sourceOutputIndex: 0,
    unlockingScript: Script.fromASM('OP_TRUE')
  })
  parent.addP2PKHOutput(input.sender.rootKey.toAddress(), input.price + 2000)
  parent.merklePath = MerklePath.fromCoinbaseTxidAndHeight(parent.id('hex'), HEIGHT)

  const child = new Transaction()
  child.addInput({
    sourceTransaction: parent,
    sourceOutputIndex: 0,
    unlockingScriptTemplate: new P2PKH().unlock(input.sender.rootKey)
  })
  child.addP2PKHOutput(
    input.wrongOutput ? input.sender.rootKey.toAddress() : derived.toAddress(),
    input.price
  )
  child.addP2PKHOutput(input.sender.rootKey.toAddress(), 2000)
  await child.sign()
  if (input.corruptUnlock) {
    const script = child.inputs[0].unlockingScript
    if (!script) throw new Error('missing unlocking script')
    const bytes = script.toBinary()
    bytes[0] = bytes[0] === 0 ? 1 : 0
    child.inputs[0].unlockingScript = Script.fromBinary(bytes)
  }

  const beef = new Beef()
  beef.mergeTransaction(child)
  const atomic = beef.toBinaryAtomic(child.id('hex'))
  return {
    'x-bsv-beef': Buffer.from(atomic).toString('base64'),
    'x-bsv-sender': input.sender.identityKey,
    'x-bsv-nonce': nonce,
    'x-bsv-time': time,
    'x-bsv-vout': '0'
  }
}

export function permissiveTracker(): ChainTracker {
  return {
    async currentHeight() {
      return HEIGHT
    },
    async isValidRootForHeight(_root, height) {
      return height === HEIGHT
    }
  }
}

export function serverWallet(
  server: KeyDeriver,
  internalize: WalletInterface['internalizeAction']
): ServerWallet {
  return {
    identityKey: server.identityKey,
    keyDeriver: server,
    wallet: {
      async getPublicKey(args: {
        identityKey?: boolean
        protocolID?: WalletProtocol
        keyID?: string
        counterparty?: string
      }) {
        if (args?.identityKey) return { publicKey: server.identityKey }
        if (!args?.protocolID || !args.keyID || !args.counterparty || args.counterparty === 'self' || args.counterparty === 'anyone') {
          return { publicKey: server.identityKey }
        }
        return {
          publicKey: server.derivePublicKey(args.protocolID, args.keyID, args.counterparty).toString()
        }
      },
      internalizeAction: internalize
    } as unknown as WalletInterface
  }
}

export interface ArcDouble {
  url: string
  calls: number
  close(): Promise<void>
  setMode(mode: 'accept' | 'double-spend'): void
}

export async function startArc(delayMs: number): Promise<ArcDouble> {
  let mode: 'accept' | 'double-spend' = 'accept'
  let calls = 0
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      calls += 1
      const pathTxid = (req.url ?? '').split('/').filter(Boolean).at(-1)
      const txid = pathTxid && pathTxid !== 'tx' ? pathTxid : '11'.repeat(32)
      const wait = req.method === 'GET' ? 0 : delayMs
      setTimeout(() => {
        const txStatus = mode === 'double-spend' ? 'DOUBLE_SPEND_ATTEMPTED' : 'SEEN_ON_NETWORK'
        const body = {
          txid,
          txStatus,
          extraInfo: '',
          competingTxs: mode === 'double-spend' ? [txid] : undefined
        }
        if (!res.headersSent) {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
        }
      }, wait)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  server.unref()
  const address = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${address.port}`,
    get calls() {
      return calls
    },
    setMode(next) {
      mode = next
    },
    close() {
      if (!server.listening) return Promise.resolve()
      return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  }
}

export function arcBroadcaster(arc: ArcDouble) {
  const client = new ARC(arc.url, {}, 'test-arc')
  return async (beefBytes: number[], txid: string) => {
    const beef = Beef.fromBinary(beefBytes)
    return client.postBeef(beef, [txid])
  }
}
