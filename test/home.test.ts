import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CHROME_EXTENSION_URL,
  LATEST_ON_HOME,
  SETUP_LINKS,
  articleIndexPage,
  detectClient,
  homePage,
  primaryChoice,
  type ClientKind
} from '../src/home.js'
import type { Article } from '../src/content/types.js'

type PublicArticle = Omit<Article, 'content'>

function story(fields: Partial<PublicArticle>): PublicArticle {
  return {
    slug: 'story',
    title: 'Title',
    author: 'Author',
    date: '2026-01-01',
    excerpt: 'Excerpt',
    image: '/images/pic.png',
    price: 80000,
    ...fields
  }
}

describe('browser detection', () => {
  const cases: { ua: string; client: ClientKind }[] = [
    {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0',
      client: 'firefox'
    },
    {
      ua: 'Mozilla/5.0 (X11; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/115.0',
      client: 'firefox'
    },
    {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      client: 'chromium'
    },
    {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0',
      client: 'chromium'
    },
    {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 OPR/114.0.0.0',
      client: 'chromium'
    },
    {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 Brave/128.0.0.0',
      client: 'chromium'
    },
    {
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      client: 'ios'
    },
    {
      ua: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      client: 'ios'
    },
    {
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/128.0.6613.98 Mobile/15E148 Safari/604.1',
      client: 'ios'
    },
    {
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/128.0 Mobile/15E148 Safari/605.1.15',
      client: 'ios'
    },
    {
      ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
      client: 'android'
    },
    {
      ua: 'Mozilla/5.0 (Android 14; Mobile; rv:128.0) Gecko/128.0 Firefox/128.0',
      client: 'android'
    },
    {
      ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      client: 'unknown'
    },
    { ua: 'curl/8.7.1', client: 'unknown' },
    { ua: '', client: 'unknown' }
  ]

  for (const item of cases) {
    it(`classifies ${item.client} (${item.ua.slice(0, 24) || 'empty'}…${item.ua.slice(-12)})`, () => {
      assert.equal(detectClient(item.ua), item.client)
      assert.equal(detectClient(item.ua.toUpperCase()), item.client)
    })
  }

  it('treats a missing user agent as unknown', () => {
    assert.equal(detectClient(undefined), 'unknown')
    assert.equal(detectClient(null), 'unknown')
    assert.equal(primaryChoice('unknown'), null)
    assert.equal(primaryChoice('firefox'), 'firefox')
    assert.equal(primaryChoice('chromium'), 'chrome')
    assert.equal(primaryChoice('ios'), 'app-store')
    assert.equal(primaryChoice('android'), 'play')
  })
})

describe('onboarding homepage', () => {
  const articles = [
    story({ slug: 'newest', title: 'Newest', date: '2026-12-15', excerpt: 'Lead' }),
    story({ slug: 'middle', title: '<script>alert(1)</script>', date: '2026-12-01', price: 80000 }),
    story({ slug: 'third', title: 'Third', date: '2026-11-01' }),
    story({ slug: 'oldest', title: 'Oldest', date: '2026-01-01', image: '/images/old.png' })
  ]

  it('renders the steps, the uniform price, and only the latest stories', () => {
    const html = homePage(articles, undefined)
    assert.equal(LATEST_ON_HOME, 3)
    assert.match(html, /Pay per article/)
    assert.match(html, /Get a BSV wallet/)
    assert.match(html, /Install the extension/)
    assert.match(html, /Read an article/)
    assert.match(html, /On a phone/)
    assert.match(html, /BSV Browser/)
    assert.match(html, /Stories here are 80,000 sats/)
    assert.match(html, /no other coin/)
    assert.ok(html.includes(`href="${SETUP_LINKS.wallet}"`))
    assert.ok(html.includes(`href="${SETUP_LINKS.firefox}"`))
    assert.equal(SETUP_LINKS.chrome, CHROME_EXTENSION_URL)
    assert.ok(html.includes(`href="${CHROME_EXTENSION_URL}"`))
    assert.ok(html.includes(`href="${SETUP_LINKS.appStore}"`))
    assert.ok(html.includes(`href="${SETUP_LINKS.play}"`))
    assert.ok(html.includes('href="/articles"'))
    assert.match(html, /\/articles\/newest/)
    assert.match(html, /\/articles\/middle/)
    assert.match(html, /\/articles\/third/)
    assert.equal(html.includes('/articles/oldest'), false)
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
    assert.equal(html.includes('<script>alert'), false)
    assert.match(html, /data-client="unknown"/)
    assert.equal(html.includes('choice-primary'), false)
    assert.equal((html.match(/choice-equal/g) ?? []).length, 4)
  })

  it('states a per-story price when the stand is not uniform', () => {
    const html = homePage([
      story({ slug: 'a', price: 10 }),
      story({ slug: 'b', price: 20 })
    ], '')
    assert.match(html, /Each story shows its own price in satoshis/)
    assert.equal(html.includes('Stories here are'), false)
  })

  it('keeps the full list on the index page', () => {
    const html = articleIndexPage(articles)
    assert.match(html, /The full edition/)
    assert.match(html, /href="\/#setup"/)
    for (const article of articles) {
      assert.match(html, new RegExp(`/articles/${article.slug}`))
    }
  })
})
