/**
 * Times the live services the article wallet calls while accepting a payment.
 * It does not build or broadcast a spendable transaction.
 *
 *   npx tsx scripts/probe-payment-services.ts
 */
const userAgent = 'Mozilla/5.0 (compatible; now-times-payment-probe/1.0)'

async function probe(name: string, url: string, init?: RequestInit): Promise<void> {
  const started = performance.now()
  try {
    const response = await fetch(url, {
      ...init,
      headers: { 'user-agent': userAgent, ...(init?.headers ?? {}) },
      signal: AbortSignal.timeout(20_000)
    })
    const body = (await response.text()).slice(0, 160).replace(/\s+/g, ' ')
    console.log(JSON.stringify({
      probe: name,
      status: response.status,
      ms: Math.round(performance.now() - started),
      body
    }))
  } catch (error) {
    console.log(JSON.stringify({
      probe: name,
      error: error instanceof Error ? error.name : 'error',
      ms: Math.round(performance.now() - started)
    }))
  }
}

await probe('article-402', 'https://now.bsvblockchain.tech/articles/chronicle-activates')
await probe('chaintracks-height', 'https://mainnet-chaintracks.babbage.systems/getPresentHeight')
await probe('chaintracks-header', 'https://mainnet-chaintracks.babbage.systems/findHeaderHexForHeight?height=980000')
await probe('gorillapool-policy', 'https://arc.gorillapool.io/v1/policy')
await probe('taal-policy', 'https://arc.taal.com/v1/policy')
await probe('gorillapool-invalid-tx', 'https://arc.gorillapool.io/v1/tx', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ rawTx: '00' })
})
await probe('taal-invalid-tx', 'https://arc.taal.com/v1/tx', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ rawTx: '00' })
})
await probe('whatsonchain-tip', 'https://api.whatsonchain.com/v1/bsv/main/chain/info')
await probe('storage-root', 'https://store-us-1.bsvb.tech/')
